// Predittività delle previsioni a 1 e 3 anni su tutti gli storici di una cartella (lib/horizons-backtest.js).
// La pubblicazione del sito esegue lo stesso confronto a campione a ogni aggiornamento; questo script lo fa per intero.
// Uso: node scripts/backtest-horizons.js <cartella con instruments.json e history/*.json> [simulazioni] [file di uscita]
import fs from 'node:fs';
import { BENCHMARK_SYMBOL, fileKey } from '../public/js/analyze.js';
import { horizonsBacktest } from '../lib/horizons-backtest.js';

const dir = process.argv[2];
const SIMS = Number(process.argv[3]) || 300;
const outFile = process.argv[4] || null;
if (!dir) {
  console.error('Uso: node scripts/backtest-horizons.js <cartella dati> [simulazioni] [file di uscita]');
  process.exit(1);
}
const inst = JSON.parse(fs.readFileSync(`${dir}/instruments.json`, 'utf8'));
const list = Array.isArray(inst) ? inst : inst.instruments || Object.values(inst);
const load = (sym) => { try { return JSON.parse(fs.readFileSync(`${dir}/history/${fileKey(sym)}.json`, 'utf8')); } catch { return null; } };
const benchmark = load(BENCHMARK_SYMBOL);
if (!benchmark) {
  console.error('Storico del riferimento di mercato non trovato');
  process.exit(1);
}
const t0 = Date.now();
const items = list.map((instrument) => ({ instrument, history: load(instrument.symbol) })).filter((x) => x.history);
const out = horizonsBacktest(items, benchmark, { sims: SIMS, onProgress: (n, f) => console.error(`… ${n} strumenti, ${f} previsioni, ${Math.round((Date.now() - t0) / 1000)} s`) });
console.error(`${out.forecasts} previsioni confrontate su ${out.sampled} strumenti in ${Math.round((Date.now() - t0) / 1000)} s`);

const pc = (x, d = 1) => (Number.isFinite(x) ? `${(x * 100).toFixed(d)}%` : '–');
for (const [key, s] of Object.entries(out.report)) {
  const [type, y] = key.split('_');
  console.log(`\n== ${type === 'stock' ? 'AZIONI' : 'ETF'} · orizzonte ${y === '1y' ? '1 anno' : '3 anni'} · ${s.n} previsioni`);
  console.log(`   capacità di ordinare (correlazione di rango previsto/reale): più probabile ${s.rankMedian.toFixed(2)} · guadagno prudente ${s.rankBalanced.toFixed(2)}`);
  console.log(`   guadagno: mediana prevista ${pc(s.predMedian)} · reale ${pc(s.realMedian)} | sotto il «probabile al 75%»: ${pc(s.belowP25)} (atteso 25%) | sotto la mediana prevista: ${pc(s.belowMedian)} (atteso 50%)`);
  console.log(`   perdite: probabilità prevista media ${pc(s.predLoss)} · quota reale ${pc(s.lossShare)}`);
  console.log(`   quinto migliore per «più probabile»: reale mediano ${pc(s.topMedian.real)}, in perdita ${pc(s.topMedian.loss, 0)} | quinto peggiore: ${pc(s.bottomMedian.real)}, in perdita ${pc(s.bottomMedian.loss, 0)}`);
  console.log(`   quinto migliore per guadagno prudente: reale mediano ${pc(s.topBalanced.real)}, in perdita ${pc(s.topBalanced.loss, 0)} | quinto peggiore: ${pc(s.bottomBalanced.real)}, in perdita ${pc(s.bottomBalanced.loss, 0)}`);
  for (const g of s.perOrigin) console.log(`     partenza ${g.yearsAgo} anni fa (${g.n}): ordine ${g.rankMedian.toFixed(2)} / ${g.rankBalanced.toFixed(2)} · previsto ${pc(g.predMedian)} reale ${pc(g.realMedian)} · sotto il 75%: ${pc(g.belowP25, 0)} · perdite previste ${pc(g.predLoss, 0)} reali ${pc(g.lossShare, 0)}`);
}
if (outFile) fs.writeFileSync(outFile, JSON.stringify(out, null, 1));
