// Predittività delle previsioni a 1 e 3 anni (il backtest del sito misura solo i 5 anni).
// Per ogni strumento ci si mette a una data passata, si prevede con i soli dati disponibili fino a quel giorno (stessa
// analisi dell'app, senza le stime degli analisti, che non sono storicizzate) e si confronta con quanto è successo davvero
// nei 12 e nei 36 mesi successivi. Più date di partenza, così il risultato non dipende da un solo periodo di mercato.
// Uso: node scripts/backtest-horizons.js <cartella con instruments.json e history/*.json> [simulazioni] [file di uscita]
import fs from 'node:fs';
import { analyze, DEFAULT_SETTINGS, BENCHMARK_SYMBOL, fileKey } from '../public/js/analyze.js';
import { netReturn, DEFAULT_OPTIONS } from '../public/js/montecarlo.js';
import { spearman } from '../public/js/backtest.js';

const dir = process.argv[2];
const SIMS = Number(process.argv[3]) || 400;
const outFile = process.argv[4] || null;
if (!dir) {
  console.error('Uso: node scripts/backtest-horizons.js <cartella dati> [simulazioni] [file di uscita]');
  process.exit(1);
}
const inst = JSON.parse(fs.readFileSync(`${dir}/instruments.json`, 'utf8'));
const list = (Array.isArray(inst) ? inst : inst.instruments || Object.values(inst)).filter((i) => (i.type === 'stock' || i.type === 'etf') && !i.leveraged);
const load = (sym) => { try { return JSON.parse(fs.readFileSync(`${dir}/history/${fileKey(sym)}.json`, 'utf8')); } catch { return null; } };
const benchmark = load(BENCHMARK_SYMBOL);
if (!benchmark) { console.error('Storico del riferimento di mercato non trovato'); process.exit(1); }

const W = 52;
// partenze (settimane fa) e orizzonti (anni) misurabili da ciascuna
const ORIGINS = [[52, [1]], [104, [1]], [156, [1, 3]], [208, [1, 3]], [312, [1, 3]]];
const o = { ...DEFAULT_OPTIONS, ...DEFAULT_SETTINGS.mc, sims: SIMS, seed: 12345 };
const cut = (h, t0) => { const k = h.timestamps.findIndex((t) => t > t0); const end = k === -1 ? h.timestamps.length : k; return { timestamps: h.timestamps.slice(0, end), closesEur: h.closesEur.slice(0, end) }; };
const midOf = (sim, y) => sim.mid?.[y] || null;

const rows = [];
let done = 0;
const t00 = Date.now();
for (const i of list) {
  const h = load(i.symbol);
  if (++done % 2000 === 0) console.error(`… ${done}/${list.length} strumenti, ${rows.length} previsioni, ${Math.round((Date.now() - t00) / 1000)} s`);
  if (!h?.closesEur?.length) continue;
  const p = h.closesEur;
  const ts = h.timestamps;
  for (const [ago, years] of ORIGINS) {
    const i0 = p.length - 1 - ago;
    if (i0 < 3 * W) continue; // almeno 3 anni di dati prima della data di partenza
    const t0 = ts[i0];
    let res;
    try {
      res = analyze({ instrument: i, history: { timestamps: ts.slice(0, i0 + 1), closesEur: p.slice(0, i0 + 1) }, benchmark: cut(benchmark, t0), cryptoBenchmark: null, fundamentals: null }, { mc: o, outlook: { ...DEFAULT_SETTINGS.outlook, mode: 'forward' } });
    } catch { continue; }
    const sim = res?.sim;
    if (!sim?.ok) continue;
    for (const y of years) {
      const m = midOf(sim, y);
      const end = i0 + y * W;
      if (!m || end > p.length - 1 || !(p[end] > 0) || !(p[i0] > 0)) continue;
      const real = netReturn(p[end] / p[i0] - 1, o);
      const pm = m.netMedian ?? m.m, pq = m.netP25 ?? m.q, pl = m.probLoss ?? m.l, pb = m.balanced ?? m.b;
      if (![real, pm, pq, pl, pb].every(Number.isFinite)) continue;
      rows.push({ type: i.type, y, ago, real, pm, pq, pl, pb });
    }
  }
}
console.error(`${rows.length} previsioni confrontate in ${Math.round((Date.now() - t00) / 1000)} s`);

const pc = (x, d = 1) => (Number.isFinite(x) ? `${(x * 100).toFixed(d)}%` : '–');
const med = (a) => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
function stats(r) {
  if (r.length < 100) return null;
  const real = r.map((x) => x.real);
  const byB = r.slice().sort((a, b) => b.pb - a.pb);
  const q = Math.floor(r.length / 5);
  const top = byB.slice(0, q), bottom = byB.slice(-q);
  const buckets = [[0, 0.2], [0.2, 0.4], [0.4, 0.6], [0.6, 1.01]].map(([lo, hi]) => {
    const g = r.filter((x) => x.pl >= lo && x.pl < hi);
    return { range: `${lo * 100}–${Math.min(100, hi * 100)}%`, n: g.length, predicted: g.length ? g.reduce((s, x) => s + x.pl, 0) / g.length : null, realized: g.length ? g.filter((x) => x.real < 0).length / g.length : null };
  });
  return {
    n: r.length,
    rankMedian: spearman(r.map((x) => x.pm), real),
    rankBalanced: spearman(r.map((x) => x.pb), real),
    belowP25: r.filter((x) => x.real < x.pq).length / r.length, // atteso 25%
    belowMedian: r.filter((x) => x.real < x.pm).length / r.length, // atteso 50%
    predMedian: med(r.map((x) => x.pm)),
    realMedian: med(real),
    lossShare: r.filter((x) => x.real < 0).length / r.length,
    predLoss: r.reduce((s, x) => s + x.pl, 0) / r.length,
    topReal: med(top.map((x) => x.real)), topLoss: top.filter((x) => x.real < 0).length / top.length,
    bottomReal: med(bottom.map((x) => x.real)), bottomLoss: bottom.filter((x) => x.real < 0).length / bottom.length,
    buckets,
  };
}
const report = {};
for (const y of [1, 3]) {
  for (const type of ['stock', 'etf']) {
    const all = rows.filter((x) => x.y === y && x.type === type);
    const s = stats(all);
    if (!s) continue;
    const perOrigin = [...new Set(all.map((x) => x.ago))].sort((a, b) => a - b).map((ago) => { const g = all.filter((x) => x.ago === ago); const st = stats(g); return st ? { yearsAgo: ago / W, n: st.n, rankMedian: st.rankMedian, rankBalanced: st.rankBalanced, realMedian: st.realMedian, predMedian: st.predMedian, belowP25: st.belowP25, lossShare: st.lossShare, predLoss: st.predLoss } : null; }).filter(Boolean);
    report[`${type}_${y}y`] = { ...s, perOrigin };
    console.log(`\n== ${type === 'stock' ? 'AZIONI' : 'ETF'} · orizzonte ${y} ${y === 1 ? 'anno' : 'anni'} · ${s.n} previsioni`);
    console.log(`   capacità di ordinare (correlazione di rango previsto/reale): mediana ${s.rankMedian.toFixed(2)} · guadagno prudente ${s.rankBalanced.toFixed(2)}`);
    console.log(`   guadagno: mediana prevista ${pc(s.predMedian)} · reale ${pc(s.realMedian)} | sotto il «probabile al 75%»: ${pc(s.belowP25)} (atteso 25%) | sotto la mediana prevista: ${pc(s.belowMedian)} (atteso 50%)`);
    console.log(`   perdite: probabilità prevista media ${pc(s.predLoss)} · quota reale ${pc(s.lossShare)} | per fascia: ${s.buckets.filter((b) => b.n >= 30).map((b) => `${b.range}: prevista ${pc(b.predicted, 0)} reale ${pc(b.realized, 0)} (${b.n})`).join(' · ')}`);
    console.log(`   quinto migliore per guadagno prudente: reale mediano ${pc(s.topReal)}, in perdita ${pc(s.topLoss, 0)} | quinto peggiore: ${pc(s.bottomReal)}, in perdita ${pc(s.bottomLoss, 0)}`);
    for (const g of perOrigin) console.log(`     partenza ${g.yearsAgo} anni fa (${g.n}): ordine ${g.rankMedian.toFixed(2)} / ${g.rankBalanced.toFixed(2)} · previsto ${pc(g.predMedian)} reale ${pc(g.realMedian)} · sotto il 75%: ${pc(g.belowP25, 0)} · perdite previste ${pc(g.predLoss, 0)} reali ${pc(g.lossShare, 0)}`);
  }
}
if (outFile) fs.writeFileSync(outFile, JSON.stringify({ generatedAt: new Date().toISOString(), sims: SIMS, origins: ORIGINS, report }, null, 1));
