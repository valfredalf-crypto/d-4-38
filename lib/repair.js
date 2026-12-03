// Riparazione degli storici con una seconda fonte (3/12/2026).
// Gli storici settimanali contengono a volte salti che non sono movimenti reali del titolo: un prezzo sbagliato per una sola
// settimana (dimezzato e poi tornato dov'era), un frazionamento o raggruppamento di azioni non corretto dalla fonte. Gonfiano
// volatilità e perdita massima, o inventano guadagni. Ma con i soli prezzi non si distinguono da un crollo vero (FMC, ottobre
// 2025: −50% reale in una settimana, lo stesso rapporto di un frazionamento 2:1). Regola: un salto anomalo si corregge SOLO
// se una seconda fonte indipendente, per lo stesso titolo e la stessa settimana, non lo mostra. Se la seconda fonte lo conferma
// o non c'è, lo storico resta com'è. Funzioni pure: le serie arrivano già scaricate.

const WEEK = 604800;
/** Stessa settimana in due serie: da sabato a venerdì (come weekKey in public/js/outlook.js). */
const weekOf = (ts) => Math.floor((ts + 5 * 86400) / WEEK);

/** Deviazione tipica robusta dei rendimenti settimanali (mediana degli scarti assoluti × 1,4826): non risente dei salti. */
export function robustSigma(closes) {
  const a = [];
  for (let i = 1; i < closes.length; i++) if (closes[i] > 0 && closes[i - 1] > 0) a.push(Math.abs(Math.log(closes[i] / closes[i - 1])));
  if (!a.length) return 0;
  a.sort((x, y) => x - y);
  return a[Math.floor(a.length / 2)] * 1.4826;
}

/** Soglie: un salto è «anomalo» oltre il 30% (in logaritmo) e oltre 6 deviazioni tipiche. */
export const JUMP = { minLog: 0.3, sigmas: 6, revert: 0.1, same: 0.15 };

/**
 * Salti anomali di uno storico settimanale: [{ i, t, log, kind }].
 *   kind 'revert': il prezzo salta alla settimana i e a quella dopo torna entro il 10% dal livello di prima (punto sospetto)
 *   kind 'step'  : il prezzo cambia livello e resta lì (frazionamento non corretto, oppure movimento vero)
 * L'ultima settimana non si giudica (manca la successiva per sapere se rientra).
 */
export function findJumps(timestamps, closes, t = JUMP) {
  const out = [];
  if (!closes || closes.length < 30) return out;
  const thr = Math.max(t.minLog, t.sigmas * robustSigma(closes));
  for (let i = 1; i < closes.length - 1; i++) {
    if (!(closes[i] > 0) || !(closes[i - 1] > 0) || !(closes[i + 1] > 0)) continue;
    const log = Math.log(closes[i] / closes[i - 1]);
    if (Math.abs(log) < thr) continue;
    const back = Math.log(closes[i + 1] / closes[i - 1]);
    if (Math.abs(back) < t.revert) {
      out.push({ i, t: timestamps[i], log, kind: 'revert' });
      i++; // il rientro della settimana dopo fa parte dello stesso salto
    } else out.push({ i, t: timestamps[i], log, kind: 'step' });
  }
  return out;
}

const SPLIT_N = [2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 15, 20, 25, 30, 40, 50, 100];
/** Il rapporto è quello di un frazionamento N:1 o di un raggruppamento 1:N (entro il 3%)? */
export function splitLike(ratio, tol = 0.03) {
  if (!(ratio > 0)) return false;
  return SPLIT_N.some((n) => Math.abs(ratio / n - 1) <= tol || Math.abs(ratio * n - 1) <= tol);
}
/**
 * Salto «sospetto», cioè da confrontare con la seconda fonte: un punto che rientra la settimana dopo, oppure uno scalino con
 * rapporto da frazionamento. Gli altri movimenti forti (−35%, +60%…) sono normali per molte azioni e non si toccano.
 */
export const suspicious = (j) => j.kind === 'revert' || splitLike(Math.exp(j.log));

/**
 * La seconda fonte è davvero lo stesso titolo? Correlazione dei rendimenti settimanali nelle settimane comuni, escluse quelle
 * dei salti: almeno 0,5 su almeno 52 settimane. Una ricerca per ISIN può restituire un altro titolo: senza questa prova un
 * crollo vero verrebbe «smentito» da una serie che non c'entra.
 */
export function sameSecurity(timestamps, closes, ref, skip = new Set()) {
  if (!ref?.timestamps?.length) return false;
  const idx = new Map();
  ref.timestamps.forEach((x, k) => idx.set(weekOf(x), k));
  const xs = [];
  const ys = [];
  for (let i = 1; i < closes.length; i++) {
    if (skip.has(i) || skip.has(i - 1) || skip.has(i + 1)) continue;
    const a = idx.get(weekOf(timestamps[i - 1]));
    const b = idx.get(weekOf(timestamps[i]));
    if (a == null || b == null || b !== a + 1) continue;
    const x = Math.log(closes[i] / closes[i - 1]);
    const y = Math.log(ref.closes[b] / ref.closes[a]);
    if (Number.isFinite(x) && Number.isFinite(y)) { xs.push(x); ys.push(y); }
  }
  const n = xs.length;
  if (n < 52) return false;
  const mx = xs.reduce((s, v) => s + v, 0) / n;
  const my = ys.reduce((s, v) => s + v, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let k = 0; k < n; k++) { sxy += (xs[k] - mx) * (ys[k] - my); sxx += (xs[k] - mx) ** 2; syy += (ys[k] - my) ** 2; }
  return sxx > 0 && syy > 0 && sxy / Math.sqrt(sxx * syy) >= 0.5;
}

/** Rendimento (logaritmico) della seconda fonte nella settimana del salto; null se le settimane mancano. */
export function refMove(jump, timestamps, ref) {
  if (!ref?.timestamps?.length) return null;
  const idx = new Map();
  ref.timestamps.forEach((x, k) => idx.set(weekOf(x), k));
  const a = idx.get(weekOf(timestamps[jump.i - 1]));
  const b = idx.get(weekOf(timestamps[jump.i]));
  if (a == null || b == null || b <= a || b - a > 2) return null;
  const pa = ref.closes[a];
  const pb = ref.closes[b];
  return pa > 0 && pb > 0 ? Math.log(pb / pa) : null;
}

/**
 * Lo stesso intervallo nella seconda fonte. 'confirmed': anche lì il prezzo si muove allo stesso modo (movimento vero);
 * 'contradicted': lì il prezzo resta fermo (entro il 15%); 'unknown': settimane mancanti o esito a metà strada.
 */
export function crossCheck(jump, timestamps, ref, t = JUMP) {
  const refLog = refMove(jump, timestamps, ref);
  if (refLog == null) return 'unknown';
  if (Math.abs(refLog - jump.log) <= Math.max(t.same, 0.35 * Math.abs(jump.log))) return 'confirmed';
  if (Math.abs(refLog) <= t.same) return 'contradicted';
  return 'unknown';
}

/**
 * Corregge i salti smentiti dalla seconda fonte. history: { timestamps, closesEur }; ref: { timestamps, closes } (stessa
 * cadenza settimanale; la valuta può essere diversa: su una settimana il cambio pesa pochi punti, i salti decine).
 *   'revert' smentito: il punto sbagliato prende la media geometrica dei due vicini;
 *   'step'   smentito: tutti i prezzi precedenti si riportano al livello nuovo (come fa una serie corretta per i frazionamenti),
 *                     togliendo solo l'eccesso rispetto al movimento della seconda fonte in quella settimana.
 * Si confrontano solo i salti sospetti (suspicious) e solo se la seconda fonte è lo stesso titolo (sameSecurity).
 * Restituisce { history, fixed: [{ date, ratio, kind }], confirmed, unknown }. Senza salti restituisce lo stesso oggetto history.
 */
export function repairHistory(history, ref, t = JUMP) {
  const ts = history?.timestamps || [];
  const src = history?.closesEur || [];
  const all = findJumps(ts, src, t);
  const jumps = all.filter(suspicious);
  if (!jumps.length) return { history, fixed: [], confirmed: 0, unknown: 0 };
  if (!sameSecurity(ts, src, ref, new Set(all.map((j) => j.i)))) return { history, fixed: [], confirmed: 0, unknown: jumps.length };
  const c = src.slice();
  const fixed = [];
  let confirmed = 0;
  let unknown = 0;
  for (const j of jumps) {
    const verdict = crossCheck(j, ts, ref, t);
    if (verdict === 'confirmed') { confirmed++; continue; }
    if (verdict !== 'contradicted') { unknown++; continue; }
    const date = new Date(ts[j.i] * 1000).toISOString().slice(0, 10);
    let excess;
    if (j.kind === 'revert') {
      const good = Math.sqrt(c[j.i - 1] * c[j.i + 1]);
      excess = Math.log(c[j.i] / good); // di quanto il punto sbagliato si scosta dal livello vero
      c[j.i] = +good.toPrecision(8);
    } else {
      // si toglie solo l'eccesso rispetto alla seconda fonte: il movimento vero di quella settimana resta
      excess = j.log - refMove(j, ts, ref);
      const k = Math.exp(excess);
      for (let q = 0; q < j.i; q++) c[q] = +(c[q] * k).toPrecision(8);
    }
    fixed.push({ date, ratio: +Math.exp(j.log).toFixed(4), kind: j.kind, t: ts[j.i], log: j.log, excess });
  }
  return { history: fixed.length ? { ...history, closesEur: c } : history, fixed, confirmed, unknown };
}

/**
 * Le stesse correzioni sulla serie giornaliera degli ultimi 2 anni ({ timestamps, closesEur }), senza altre richieste: la
 * decisione è già stata presa, e confermata dalla seconda fonte, sullo storico settimanale. fixes = repairHistory(...).fixed.
 *   'step'  : nella settimana del salto si cerca il giorno con lo stesso salto e si riportano al livello nuovo i giorni prima;
 *   'revert': i giorni attorno alla settimana sbagliata che stanno al livello sbagliato tornano a quello vero.
 * Se nella serie giornaliera il salto non si ritrova (già corretta, o fuori dai 2 anni) non si tocca nulla.
 * Restituisce la stessa serie se non cambia niente.
 */
export function repairDaily(recent, fixes) {
  const ts = recent?.timestamps || [];
  const src = recent?.closesEur || [];
  if (!fixes?.length || src.length < 20) return recent;
  const c = src.slice();
  const DAY = 86400;
  let changed = false;
  for (const f of [...fixes].sort((a, b) => a.t - b.t)) {
    if (!Number.isFinite(f.t) || !Number.isFinite(f.excess) || Math.abs(f.excess) < 0.2) continue;
    if (f.kind === 'step') {
      // il giorno del salto: nella settimana del punto settimanale (da un giorno prima a sette dopo il suo lunedì)
      let best = -1;
      let bestLog = 0;
      for (let d = 1; d < c.length; d++) {
        if (ts[d] < f.t - DAY || ts[d] >= f.t + 7 * DAY) continue;
        const l = Math.log(c[d] / c[d - 1]);
        if (Math.abs(l) > Math.abs(bestLog)) { best = d; bestLog = l; }
      }
      // deve essere lo stesso salto: stesso verso e ampiezza vicina all'eccesso tolto sul settimanale
      if (best < 0 || Math.sign(bestLog) !== Math.sign(f.excess) || Math.abs(bestLog - f.excess) > 0.25) continue;
      const k = Math.exp(f.excess);
      for (let q = 0; q < best; q++) c[q] = +(c[q] * k).toPrecision(8);
      changed = true;
    } else {
      // livello vero: mediana dei 10 giorni prima della settimana sbagliata
      const before = [];
      for (let d = c.length - 1; d >= 0 && before.length < 10; d--) if (ts[d] < f.t - DAY) before.push(c[d]);
      if (before.length < 5) continue;
      before.sort((a, b) => a - b);
      const base = before[Math.floor(before.length / 2)];
      const k = Math.exp(f.excess);
      for (let d = 0; d < c.length; d++) {
        if (ts[d] < f.t - DAY || ts[d] >= f.t + 14 * DAY) continue;
        if (Math.abs(Math.log(c[d] / base) - f.excess) <= 0.15) { c[d] = +(c[d] / k).toPrecision(8); changed = true; }
      }
    }
  }
  return changed ? { ...recent, closesEur: c } : recent;
}
