// Controllo permanente della regola «prezzi e variazioni di oggi = LS Exchange». Funzioni pure: lavorano solo su dati già
// scaricati o già pubblicati (quotazioni e storici di LS nella memoria del PC, feed, live.json). Non chiedono MAI nulla a
// LS Exchange, non provocano riletture e non cambiano l'ordine delle richieste: contano, marcano e riferiscono.
//   auditFeed  sul PC, prima di pubblicare il feed: confronti LS-contro-LS sulle voci che stanno per uscire;
//   auditLive  sul PC, a ogni nuovo live.json: ciò che è pubblicato rispetta la regola ed è uguale a ciò che il PC ha letto?
import { FRESH, lsSession, lsReading, lsPoint, kindOf, readingValid, prevSessionDay, sessionOfDay, closeFromDaily } from './lsfresh.js';

/**
 * Tolleranze (scarto relativo; per le variazioni: differenza assoluta). Valori misurati il 5/12/2026 con queste stesse
 * funzioni sulla memoria del PC (seduta di venerdì 4/12: 4.034 quotazioni e 5.100 storici già salvati, nessuna richiesta):
 *   ref    riferimento della variazione (prezzo ÷ (1 + variazione)) contro la chiusura del giorno feriale precedente nello
 *          storico LS: 1.342 confronti, 1.339 entro lo 0,05%, 1.341 entro lo 0,1%, massimo 0,143%  → tolleranza 0,5%
 *   pair   quotazione contro il punto dello stesso giorno di uno storico raccolto entro 10 minuti: 16 confronti, massimo
 *          0,226%  → tolleranza 1%
 *   close  chiusura ricavata dallo storico (raccolto almeno 60 minuti dopo la chiusura) contro lettura fatta dopo la
 *          chiusura: 98 confronti, massimo 0,056% sul prezzo e 0,057 punti sulla variazione  → tolleranza 0,2% (e 0,2 punti).
 *          Con gli storici raccolti PRIMA della chiusura lo scarto arriva al 3,96% (56 confronti): per questo sono esclusi.
 * Una sola seduta misurata, a borsa chiusa: da riconfermare su una seduta aperta prima di dare effetto ai marchi.
 */
export const TOL = Object.freeze({ ref: 0.005, pair: 0.01, close: 0.002, pairWindowMin: 10 });
/** Quanti esempi al massimo in un rapporto. */
export const MAX_EXAMPLES = 10;

const MIN = 60e3;
const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const r4 = (x) => Math.round(x * 1e4) / 1e4; // come i numeri pubblicati (tableQuote)
const r6 = (x) => Math.round(x * 1e6) / 1e6;
const pairsOf = (x) => (x instanceof Map ? [...x.entries()] : x && typeof x === 'object' ? Object.entries(x) : []);
const getter = (x) => (typeof x === 'function' ? x : x instanceof Map ? (k) => x.get(k) ?? x.get(String(k)) : (k) => x?.[k]);
const priceOf = (v) => (fin(v?.price) && v.price > 0 ? v.price : fin(v?.priceEur) && v.priceEur > 0 ? v.priceEur : null);
const histOf = (h) => (h?.value && typeof h.value === 'object' ? { at: h.at, dTs: h.value.dTs, dCl: h.value.dCl } : h);
/** Valore dello storico giornaliero per un giorno di Berlino ('AAAA-MM-GG'), cercando dalla fine; null se manca. */
function dailyValue(h, day) {
  if (!h || !Array.isArray(h.dTs) || !Array.isArray(h.dCl)) return null;
  for (let i = h.dTs.length - 1; i >= 0; i--) {
    const p = lsPoint(h.dTs[i], 'hist');
    if (!p) continue;
    if (p.day === day) return fin(h.dCl[i]) && h.dCl[i] > 0 ? h.dCl[i] : null;
    if (p.day < day) return null;
  }
  return null;
}

/**
 * Controllo delle voci che il PC sta per pubblicare nel feed. `quotes`: id → voce { at, value } (oggetto o Map); `hists`:
 * id → storico salvato { at, value: { dTs, dCl } } (oggetto, Map o funzione); `reads` (facoltativo): id → lettura grezza
 * del PC, per confrontare una chiusura ricavata dallo storico con la lettura fatta dopo la chiusura quando si pubblica la prima.
 * Per ogni voce: prezzo valido, tipo noto, lettura non nel futuro, stato secondo lsReading; poi tre confronti LS-contro-LS:
 *   ref    riferimento della variazione contro la chiusura del giorno feriale precedente nello storico (solo se lo storico è
 *          stato raccolto almeno 60 minuti dopo quella chiusura: altrimenti non è confrontabile);
 *   pair   prezzo contro il punto dello stesso giorno di uno storico raccolto entro 10 minuti dalla lettura;
 *   close  a borsa chiusa, chiusura ricavata dallo storico contro lettura fatta dopo la chiusura, quando ci sono entrambe.
 * Non modifica nulla. → conteggi, `flagged` (id → motivo: bad, clock, ref, pair, close) e al massimo 10 esempi.
 */
export function auditFeed(quotes, hists, now = Date.now(), reads = null) {
  const S = lsSession(now);
  const hist = getter(hists);
  const read = getter(reads);
  const skew = FRESH.clockSkewMin * MIN;
  const out = {
    at: now, session: S ? { day: S.day, open: S.open, doubt: S.doubt } : null,
    checked: 0, states: { live: 0, grey: 0, close: 0, wait: 0 }, waitWhy: {}, legacy: 0, invalid: 0, future: 0,
    refChecked: 0, refBad: 0, refMax: 0, pairChecked: 0, pairBad: 0, pairMax: 0, closeChecked: 0, closeBad: 0, closeMax: 0,
    flagged: {}, flaggedCount: 0, examples: [],
  };
  const flag = (id, why, detail) => {
    if (!(id in out.flagged)) {
      out.flagged[id] = why;
      out.flaggedCount++;
    }
    if (out.examples.length < MAX_EXAMPLES) out.examples.push({ id, why, ...detail });
  };
  for (const [id, e] of pairsOf(quotes)) {
    out.checked++;
    const v = e?.value;
    const price = priceOf(v);
    const kind = v ? kindOf(e) : null;
    if (price === null || !kind || !fin(e?.at)) {
      out.invalid++;
      out.states.wait++;
      flag(id, 'bad', { price: v?.price ?? null, kind: v?.kind ?? null });
      continue;
    }
    if (v.kind === undefined || v.kind === null || v.kind === '') out.legacy++;
    if (e.at > now + skew) {
      out.future++;
      flag(id, 'clock', { readAt: e.at });
    }
    // lo stato si giudica senza un marchio già presente: il controllo rifà i confronti a ogni giro
    const r = lsReading(v.flag ? { at: e.at, value: { ...v, flag: undefined } } : e, now);
    out.states[r.state]++;
    if (r.state === 'wait') {
      out.waitWhy[r.why] = (out.waitWhy[r.why] || 0) + 1;
      continue; // nessun numero di oggi da mostrare: niente da confrontare
    }
    const h = histOf(hist(id));
    const chg = fin(v.changePct) && v.changePct > -1 ? v.changePct : null;
    if (kind === 'intraday') {
      // ref: il riferimento di LS coincide con la chiusura del giorno feriale precedente del suo stesso storico?
      const prevDay = prevSessionDay(r.day);
      const prev = sessionOfDay(prevDay);
      if (chg !== null && h && prev && !prev.doubt && fin(h.at) && h.at >= prev.closeAt + FRESH.histMarginMin * MIN) {
        const ref = dailyValue(h, prevDay);
        if (ref !== null) {
          const implied = price / (1 + chg);
          const diff = Math.abs(implied / ref - 1);
          out.refChecked++;
          out.refMax = Math.max(out.refMax, r6(diff));
          if (diff > TOL.ref) {
            out.refBad++;
            flag(id, 'ref', { price, changePct: r6(chg), implied: r6(implied), hist: ref, diff: r6(diff) });
          }
        }
      }
      // pair: le due serie di LS (intraday e giornaliera) lette a pochi minuti di distanza danno lo stesso prezzo?
      if (h && fin(h.at) && Math.abs(h.at - e.at) <= TOL.pairWindowMin * MIN) {
        const same = dailyValue(h, r.day);
        if (same !== null) {
          const diff = Math.abs(price / same - 1);
          out.pairChecked++;
          out.pairMax = Math.max(out.pairMax, r6(diff));
          if (diff > TOL.pair) {
            out.pairBad++;
            flag(id, 'pair', { price, hist: same, diff: r6(diff) });
          }
        }
      }
    }
    // close: chiusura ricavata dallo storico contro lettura fatta dopo la chiusura
    if (r.state === 'close') {
      let derived = null;
      let late = null;
      if (r.why === 'read') {
        derived = closeFromDaily(h, S);
        late = { price, changePct: chg };
      } else {
        const other = read(id);
        const ro = other ? lsReading(other, now) : null;
        if (ro?.state === 'close' && ro.why === 'read') {
          derived = { price, changePct: chg };
          late = { price: ro.price, changePct: ro.changePct };
        }
      }
      if (derived && late) {
        const dp = Math.abs(late.price / derived.price - 1);
        const dc = fin(late.changePct) && fin(derived.changePct) ? Math.abs(late.changePct - derived.changePct) : 0;
        out.closeChecked++;
        out.closeMax = Math.max(out.closeMax, r6(dp));
        if (dp > TOL.close || dc > TOL.close) {
          out.closeBad++;
          flag(id, 'close', { read: late.price, daily: derived.price, diff: r6(dp), changeRead: fin(late.changePct) ? r6(late.changePct) : null, changeDaily: fin(derived.changePct) ? r6(derived.changePct) : null });
        }
      }
    }
  }
  return out;
}

/**
 * Voci con il marchio del controllo: copia di `quotes` (oggetto id → voce) in cui le voci segnate portano `value.flag` = motivo;
 * le altre restano uguali e un marchio di un giro precedente viene tolto. Mai uno scarto silenzioso: la voce resta nel feed.
 */
export function withFlags(quotes, flagged = {}) {
  const out = {};
  for (const [id, e] of pairsOf(quotes)) {
    if (id in flagged && e?.value) out[id] = { ...e, value: { ...e.value, flag: flagged[id] } };
    else if (e?.value?.flag) {
      const { flag, ...value } = e.value;
      out[id] = { ...e, value };
    } else out[id] = e;
  }
  return out;
}

/**
 * Revisione di live.json già pubblicato. `live` = { generatedAt (o stampedAt, l'istante usato per il timbro), quotes: simbolo →
 * { priceEur, changePct, src, at, mt, kind, … } }; `localEntries`: id LS → voce che il PC ha pubblicato nel feed (oggetto o
 * Map); `info.ids`: simbolo → id LS (oggetto o Map; i simboli «LS:<id>» si riconoscono da soli); `info.crypto`: Set dei
 * simboli crypto (in più di `src: 'crypto'`).
 * Regola: per uno strumento non crypto la variazione di oggi pubblicata è non nulla SOLO se è una lettura LS (`src: 'ls'`)
 * valida (numero pieno o chiusura) all'istante del timbro; se è la stessa lettura del PC (stessa ora), prezzo e variazione
 * sono uguali a 4 decimali. Il formato di prima, senza `src`, non è verificabile: si conta, non è una violazione.
 * → conteggi, `flagged` (simbolo → motivo: src, stamp, stale, diff) e al massimo 10 esempi. Non modifica nulla.
 */
export function auditLive(live, localEntries, now = Date.now(), info = {}) {
  const gen = Date.parse(live?.stampedAt || live?.generatedAt);
  const local = getter(localEntries);
  const idOf = getter(info?.ids);
  const crypto = info?.crypto instanceof Set ? info.crypto : new Set(info?.crypto || []);
  const out = {
    at: now, generatedAt: live?.generatedAt ?? null, clock: false,
    checked: 0, crypto: 0, legacy: 0, waiting: 0, valid: 0, same: 0, older: 0, unknown: 0,
    violations: 0, byWhy: { src: 0, stamp: 0, stale: 0, diff: 0 }, flagged: {}, examples: [],
  };
  if (!fin(gen)) return { ...out, error: 'generatedAt' };
  out.clock = gen > now + FRESH.clockSkewMin * MIN; // dati pubblicati «nel futuro»: orologio del PC indietro
  const bad = (sym, why, detail) => {
    out.violations++;
    out.byWhy[why]++;
    out.flagged[sym] = why;
    if (out.examples.length < MAX_EXAMPLES) out.examples.push({ symbol: sym, why, ...detail });
  };
  for (const [sym, q] of pairsOf(live?.quotes)) {
    if (!q || typeof q !== 'object') continue;
    out.checked++;
    if (q.src === 'crypto' || crypto.has(sym)) {
      out.crypto++;
      continue;
    }
    const chg = q.changePct ?? null;
    if (q.src === undefined || q.src === null) {
      if (chg !== null) out.legacy++; // variazione pubblicata senza fonte (formato di prima): non verificabile
      else out.waiting++;
      continue;
    }
    if (chg === null) {
      out.waiting++;
      continue;
    }
    if (q.src !== 'ls') {
      bad(sym, 'src', { src: q.src, changePct: chg });
      continue;
    }
    if (!fin(q.at) || !fin(q.mt) || !fin(q.priceEur) || !fin(chg)) {
      bad(sym, 'stamp', { at: q.at ?? null, mt: q.mt ?? null });
      continue;
    }
    const r = lsReading({ at: q.at, value: { price: q.priceEur, changePct: chg, marketTime: q.mt, kind: q.kind } }, gen);
    if (!readingValid(r)) {
      bad(sym, 'stale', { state: r.state, reason: r.why, readAt: q.at });
      continue;
    }
    out.valid++;
    const id = idOf(sym) ?? /^LS:(\d+)$/.exec(sym)?.[1] ?? null;
    const e = id === null ? null : local(String(id)) ?? null;
    if (!e || !fin(e.at) || e.at < q.at) out.unknown++; // lettura che il PC non ha (più) in memoria
    else if (e.at > q.at) out.older++; // il PC ha già riletto: non confrontabile
    else {
      const lp = priceOf(e.value);
      const lc = fin(e.value?.changePct) ? e.value.changePct : null;
      if (lp !== null && r4(lp) === r4(q.priceEur) && lc !== null && r4(lc) === r4(chg)) out.same++;
      else bad(sym, 'diff', { published: { priceEur: q.priceEur, changePct: chg }, pc: { priceEur: lp, changePct: lc } });
    }
  }
  return out;
}
