// Predittività delle previsioni a 1 e 3 anni (il backtest del sito, public/js/backtest.js, misura solo i 5 anni).
// Per ogni strumento ci si mette a una data passata, si prevede con i soli dati disponibili fino a quel giorno (stessa analisi
// dell'app, senza le stime degli analisti, che non sono storicizzate) e si confronta con quanto è successo davvero nei 12 e
// nei 36 mesi successivi. Più date di partenza, così il risultato non dipende da un solo periodo di mercato.
// Funzione pura sugli storici già caricati: usata dalla pubblicazione del sito (a campione) e da scripts/backtest-horizons.js.
import { analyze, DEFAULT_SETTINGS } from '../public/js/analyze.js';
import { netReturn, DEFAULT_OPTIONS } from '../public/js/montecarlo.js';
import { spearman } from '../public/js/backtest.js';

const W = 52;
/** Partenze (settimane fa) e orizzonti (anni) misurabili da ciascuna. */
export const HORIZON_ORIGINS = [[52, [1]], [104, [1]], [156, [1, 3]], [208, [1, 3]], [312, [1, 3]]];

const cut = (h, t0) => {
  const k = h.timestamps.findIndex((t) => t > t0);
  const end = k === -1 ? h.timestamps.length : k;
  return { timestamps: h.timestamps.slice(0, end), closesEur: h.closesEur.slice(0, end) };
};
const med = (a) => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };

/** Statistiche di un gruppo di previsioni { real, pm (mediana), pq (25° percentile), pl (probabilità di perdita), pb (bilanciato) }. */
export function horizonStats(r) {
  if (r.length < 100) return null;
  const real = r.map((x) => x.real);
  const byB = r.slice().sort((a, b) => b.pb - a.pb);
  const byM = r.slice().sort((a, b) => b.pm - a.pm);
  const q = Math.floor(r.length / 5);
  const lossOf = (g) => g.filter((x) => x.real < 0).length / g.length;
  return {
    n: r.length,
    rankMedian: spearman(r.map((x) => x.pm), real),
    rankBalanced: spearman(r.map((x) => x.pb), real),
    belowP25: r.filter((x) => x.real < x.pq).length / r.length, // atteso 25%
    belowMedian: r.filter((x) => x.real < x.pm).length / r.length, // atteso 50%
    predMedian: med(r.map((x) => x.pm)),
    realMedian: med(real),
    lossShare: lossOf(r),
    predLoss: r.reduce((s, x) => s + x.pl, 0) / r.length,
    topBalanced: { real: med(byB.slice(0, q).map((x) => x.real)), loss: lossOf(byB.slice(0, q)) },
    bottomBalanced: { real: med(byB.slice(-q).map((x) => x.real)), loss: lossOf(byB.slice(-q)) },
    topMedian: { real: med(byM.slice(0, q).map((x) => x.real)), loss: lossOf(byM.slice(0, q)) },
    bottomMedian: { real: med(byM.slice(-q).map((x) => x.real)), loss: lossOf(byM.slice(-q)) },
  };
}

/**
 * items: [{ instrument, history: { timestamps, closesEur } }] (azioni ed ETF non a leva); benchmark: storico del riferimento.
 * opts: { sims (simulazioni per previsione), step (uno strumento ogni `step`), onProgress }.
 * Restituisce { generatedAt, sims, sampled, forecasts, report: { stock_1y, stock_3y, etf_1y, etf_3y } } con, per ciascuno,
 * le statistiche complessive e per data di partenza (perOrigin).
 */
export function horizonsBacktest(items, benchmark, { sims = 300, step = 1, onProgress } = {}) {
  const o = { ...DEFAULT_OPTIONS, ...DEFAULT_SETTINGS.mc, sims, seed: 12345 };
  const rows = [];
  let sampled = 0;
  const list = items.filter((x) => (x.instrument.type === 'stock' || x.instrument.type === 'etf') && !x.instrument.leveraged && x.history?.closesEur?.length);
  for (let k = 0; k < list.length; k += Math.max(1, step)) {
    const { instrument: i, history: h } = list[k];
    sampled++;
    if (onProgress && sampled % 500 === 0) onProgress(sampled, rows.length);
    const p = h.closesEur;
    const ts = h.timestamps;
    for (const [ago, years] of HORIZON_ORIGINS) {
      const i0 = p.length - 1 - ago;
      if (i0 < 3 * W) continue; // almeno 3 anni di dati prima della data di partenza
      let sim;
      try {
        sim = analyze({ instrument: i, history: { timestamps: ts.slice(0, i0 + 1), closesEur: p.slice(0, i0 + 1) }, benchmark: cut(benchmark, ts[i0]), cryptoBenchmark: null, fundamentals: null }, { mc: o, outlook: { ...DEFAULT_SETTINGS.outlook, mode: 'forward' } })?.sim;
      } catch {
        continue;
      }
      if (!sim?.ok) continue;
      for (const y of years) {
        const m = sim.mid?.[y];
        const end = i0 + y * W;
        if (!m || end > p.length - 1 || !(p[end] > 0) || !(p[i0] > 0)) continue;
        const real = netReturn(p[end] / p[i0] - 1, o);
        const pm = m.netMedian ?? m.m;
        const pq = m.netP25 ?? m.q;
        const pl = m.probLoss ?? m.l;
        const pb = m.balanced ?? m.b;
        if (![real, pm, pq, pl, pb].every(Number.isFinite)) continue;
        rows.push({ type: i.type, y, ago, real, pm, pq, pl, pb });
      }
    }
  }
  const report = {};
  for (const y of [1, 3]) {
    for (const type of ['stock', 'etf']) {
      const all = rows.filter((x) => x.y === y && x.type === type);
      const s = horizonStats(all);
      if (!s) continue;
      const perOrigin = [...new Set(all.map((x) => x.ago))].sort((a, b) => a - b).map((ago) => {
        const st = horizonStats(all.filter((x) => x.ago === ago));
        return st ? { yearsAgo: ago / W, n: st.n, rankMedian: st.rankMedian, rankBalanced: st.rankBalanced, realMedian: st.realMedian, predMedian: st.predMedian, belowP25: st.belowP25, lossShare: st.lossShare, predLoss: st.predLoss } : null;
      }).filter(Boolean);
      report[`${type}_${y}y`] = { ...s, perOrigin };
    }
  }
  return { generatedAt: new Date().toISOString(), sims, sampled, forecasts: rows.length, report };
}
