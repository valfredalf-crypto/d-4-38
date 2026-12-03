// Calcolo completo di quotazioni + previsioni per tutti gli strumenti (parametri predefiniti).
// Usato dalla pubblicazione del sito (build-static) e dagli aggiornamenti live (live-loop).
import { listInstruments } from './store.js';
import { isLsSymbol, lsSearch, lsSymbol, lsQuote, setHotQuotes, lsDown } from './ls.js';
import { fingerprint, outputHash, resultInvalid, intervalCoverage, rotatingSample, summarize, stability, volCoherence } from './verify.js';
import { peek, putIfNewer } from './cache.js';
import { historyEur, quotesMany, outlook, holdings, recentEur, performanceFrom, fundInfo, yahooSymbolFor } from './market.js';
import { findJumps, suspicious, repairHistory, repairDaily } from './repair.js';
import { purityOk } from '../public/js/funnel.js';
import { marketFundamentals } from '../public/js/outlook.js';
import { analyze, radarEstimate, priorEstimate, momentumStats, applyLivePrice, isFundHolding, BENCHMARK_SYMBOL, CRYPTO_BENCHMARK_SYMBOL, DEFAULT_SETTINGS, tableResult, tableQuote } from '../public/js/analyze.js';

const MAX_HOLDING_LOOKUPS = 600;
// Solo i campi delle stime che servono al calcolo (il file pubblicato resta piccolo).
const ESTIMATE_FIELDS = ['forwardPE', 'analysts', 'growthLongTerm', 'epsGrowthNext', 'revenueGrowthNext', 'dividendYield', 'targetMean', 'price']; // targetMean/price: prezzo obiettivo dei titoli dell'ETF
function lookThrough(comp, bySymbol) {
  return {
    ...comp,
    holdings: comp.holdings.map((h) => {
      const f = bySymbol.get(h.symbol);
      return { symbol: h.symbol, name: h.name ?? null, weight: h.weight, fundamentals: f ? Object.fromEntries(ESTIMATE_FIELDS.map((k) => [k, f[k] ?? null])) : null };
    }),
  };
}

/**
 * Fondo di fondi (es. Vanguard LifeStrategy: le partecipazioni sono altri ETF): si scende di un livello,
 * sostituendo ogni ETF partecipato con i suoi titoli (peso = peso del fondo × peso del titolo nel fondo),
 * sommando i titoli ripetuti. Così la stima di crescita nasce dalle società realmente possedute.
 * `fetchHoldings(symbol)` restituisce la composizione di un ETF (o null). Restituisce null se non è un
 * fondo di fondi o se nessuna composizione dei fondi partecipati è disponibile.
 */
export async function expandFundOfFunds(comp, fetchHoldings) {
  const hs = comp?.holdings || [];
  const funds = hs.filter((h) => isFundHolding(h));
  if (!funds.length || funds.length * 2 < hs.length) return null;
  const merged = new Map();
  const add = (h, w) => {
    if (!(w > 0) || !h?.symbol) return;
    const cur = merged.get(h.symbol);
    if (cur) cur.weight += w;
    else merged.set(h.symbol, { symbol: h.symbol, name: h.name ?? null, weight: w });
  };
  let expanded = 0;
  for (const h of hs) {
    if (!isFundHolding(h)) {
      add(h, h.weight);
      continue;
    }
    const sub = await fetchHoldings(h.symbol).catch(() => null);
    if (!sub?.holdings?.length) continue;
    expanded++;
    for (const x of sub.holdings) if (!isFundHolding(x)) add(x, h.weight * x.weight);
  }
  if (!expanded) return null;
  return { ...comp, holdings: [...merged.values()].sort((a, b) => b.weight - a.weight), fundOfFunds: true, fundsExpanded: expanded, fundsTotal: funds.length };
}

// Le serie di LS Exchange sono prezzi semplici: per gli strumenti che distribuiscono dividendi si aggiunge il
// rendimento da dividendo (come le chiusure aggiustate di Yahoo), così storico e previsioni restano coerenti.
export function lsTotalReturn(inst, history, fundamentals) {
  const y = fundamentals?.dividendYield;
  if (!history || !isLsSymbol(inst.symbol) || !(y > 0 && y < 0.15) || !history.timestamps?.length) return history;
  const tEnd = history.timestamps.at(-1);
  const g = Math.log(1 + y) / (365.25 * 86400);
  return { ...history, closesEur: history.closesEur.map((c, k) => +(c * Math.exp(-g * (tEnd - history.timestamps[k]))).toPrecision(8)) };
}

const STALE_DAYS = 14;
// Cambia quando una modifica del modello sposta di proposito le volatilità: il controllo di stabilità riparte da capo.
const VERIFY_REV = 2; // 2: storici corretti con la seconda fonte (3/12/2026)
const PRICE_TOL = 0.003; // sotto questa variazione del prezzo la previsione non si ricalcola
const memo = new Map(); // simbolo → { key (dati in ingresso), price, result }: vive quanto il processo (ciclo dei dati live)
function fnv(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}
export async function computeSnapshot({ onData } = {}) {
  let staleCount = 0;
  let staleQuotes = 0;
  let histFallback = 0; // storici presi dalla fonte di riserva perché LS Exchange non li fornisce
  // storici corretti con la seconda fonte (lib/repair.js): strumenti controllati, corretti, con salti non verificabili
  const repair = { checked: 0, instruments: 0, fixed: 0, unknown: 0 };
  // SNAPSHOT_SAMPLE=N: solo uno strumento ogni tanti (circa N in tutto), per provare l'intera catena in pochi minuti
  const sampleN = Number(process.env.SNAPSHOT_SAMPLE) || 0;
  const everything = listInstruments();
  const instruments = sampleN > 0 ? everything.filter((_, k) => k % Math.max(1, Math.floor(everything.length / sampleN)) === 0) : everything;
  // Prezzi e storico: da LS Exchange (la borsa di Trade Republic) per chi vi è quotato (priceSymbol), altrimenti dal simbolo stesso.
  // Quotazioni, previsioni e file restano indicizzati per simbolo.
  const px = (i) => i.priceSymbol || i.symbol;
  const yahooOf = (i) => i.outlookSymbol || (i.priceSymbol ? i.symbol : null);
  const priced = instruments.filter((i) => i.source !== 'radar');
  const rawQuotes = await quotesMany([...new Set(priced.map(px))]);
  const quotes = {};
  for (const i of priced) {
    const q = rawQuotes[px(i)];
    if (q) quotes[i.symbol] = px(i) === i.symbol ? q : { ...q, symbol: i.symbol };
  }
  // LS Exchange non raggiungibile (guasto o protezione del sito): quotazione di riserva da Yahoo per gli strumenti che hanno
  // anche un simbolo Yahoo; più sotto il prezzo viene accettato solo se coerente con lo storico di LS (stessa quotazione)
  const noQuote = priced.filter((x) => isLsSymbol(px(x)) && !quotes[x.symbol] && yahooOf(x));
  let fallbackQuotes = 0;
  if (noQuote.length) {
    const alt = await quotesMany([...new Set(noQuote.map(yahooOf))]);
    for (const x of noQuote) {
      const q = alt[yahooOf(x)];
      if (q?.priceEur > 0) {
        quotes[x.symbol] = { ...q, symbol: x.symbol, fallback: true };
        fallbackQuotes++;
      }
    }
    console.log(`Quotazioni dalla fonte di riserva (LS Exchange non disponibile): ${fallbackQuotes} su ${noQuote.length}`);
  }
  const benchmark = await historyEur(BENCHMARK_SYMBOL).catch(() => null);
  const cryptoBenchmark = await historyEur(CRYPTO_BENCHMARK_SYMBOL).catch(() => null);
  const results = {};
  let ok = 0;
  // 1) dati: storici ed evidenze (in parallelo, dalla cache quando possibile)
  const data = new Map();
  let i = 0;
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      while (i < instruments.length) {
        const inst = instruments[i++];
        if (inst.source === 'radar') continue; // nessun dato di mercato: vedi punto 3
        try {
          // storico da LS Exchange; se LS non risponde e manca anche lo storico salvato, per questo giro vale quello di Yahoo
          let fromLs = isLsSymbol(px(inst));
          let histSym = px(inst); // simbolo da cui arriva davvero lo storico (serve anche ai prezzi giornalieri)
          let [history, fundamentals, comp] = await Promise.all([
            historyEur(px(inst)).catch((e) => {
              // fonte di riserva: il simbolo Yahoo dello strumento (lista principale) o quello delle sue stime (titoli importati)
              const alt = inst.priceSymbol ? inst.symbol : isLsSymbol(inst.symbol) ? inst.outlookSymbol : null;
              if (!alt || isLsSymbol(alt)) throw e;
              fromLs = false;
              histSym = alt;
              histFallback++;
              return historyEur(alt);
            }),
            inst.type !== 'crypto' && !(isLsSymbol(inst.symbol) && !inst.outlookSymbol) ? outlook(inst.outlookSymbol || inst.symbol).catch(() => null) : null,
            inst.type === 'etf' && !(isLsSymbol(inst.symbol) && !inst.outlookSymbol) ? holdings(inst.outlookSymbol || inst.symbol).catch(() => null) : null,
          ]);
          // Salti sospetti nello storico di LS Exchange (prezzo sbagliato per una settimana, frazionamento non corretto): si
          // confrontano con la seconda fonte e si correggono solo se questa li smentisce; un crollo vero resta com'è
          let dailyFixes = null; // le stesse correzioni, da ripetere sui prezzi giornalieri
          if (fromLs && inst.type !== 'crypto' && findJumps(history.timestamps, history.closesEur).some(suspicious)) {
            repair.checked++;
            const refSym = inst.outlookSymbol || (isLsSymbol(inst.symbol) ? (inst.isin ? await yahooSymbolFor(inst.isin).catch(() => null) : null) : inst.symbol);
            const refH = refSym && !isLsSymbol(refSym) ? await historyEur(refSym).catch(() => null) : null;
            const fix = repairHistory(history, refH ? { timestamps: refH.timestamps, closes: refH.closesEur } : null);
            if (fix.fixed.length) {
              dailyFixes = fix.fixed;
              history = fix.history;
              repair.instruments++;
              repair.fixed += fix.fixed.length;
            }
            if (fix.unknown) repair.unknown++;
          }
          // Quotazione ferma (nessuno scambio da oltre 14 giorni): prezzi e storico da LS Exchange (la borsa di Trade Republic); se
          // nemmeno lì c'è un prezzo recente, lo strumento non ha dati attendibili e non entra nelle previsioni (niente «crolli» da dati vecchi)
          if (inst.type !== 'crypto' && Date.now() / 1000 - (history.timestamps?.at(-1) || 0) > STALE_DAYS * 86400) {
            let fixed = false;
            if (inst.isin && !isLsSymbol(px(inst))) {
              const ls = await lsSearch(inst.isin).catch(() => null);
              const lh = ls?.id ? await historyEur(lsSymbol(ls.id)).catch(() => null) : null;
              if (lh && Date.now() / 1000 - (lh.timestamps.at(-1) || 0) <= STALE_DAYS * 86400) {
                history = lh;
                const lq = await lsQuote(lsSymbol(ls.id)).catch(() => null);
                if (lq) quotes[inst.symbol] = lq;
                fixed = true;
              }
            }
            if (!fixed) {
              const last = new Date((history.timestamps?.at(-1) || 0) * 1000).toLocaleDateString('it-IT');
              results[inst.symbol] = { error: `Quotazione ferma dal ${last}: nessun prezzo recente` };
              staleCount++;
              continue;
            }
          }
          const histTr = lsTotalReturn(fromLs ? { ...inst, symbol: px(inst) } : inst, history, fundamentals);
          // Quotazione ferma da oltre 5 giorni mentre lo storico è recente (dato sbagliato della fonte): vale l'ultima chiusura
          // dello storico e la variazione di oggi non viene mostrata (meglio nessun dato che uno falso)
          const q0 = quotes[inst.symbol];
          if (inst.type !== 'crypto' && q0?.marketTime && Date.now() / 1000 - q0.marketTime > 5 * 86400 && history.closesEur?.length) {
            const last = history.closesEur.at(-1);
            quotes[inst.symbol] = { symbol: inst.symbol, currency: 'EUR', price: last, priceEur: last, changePct: null, marketTime: history.timestamps.at(-1) };
            staleQuotes++;
          }
          // Quotazione di riserva: vale solo se allo stesso livello dello storico (un'altra quotazione dello stesso titolo, es. un
          // ADR, può avere un prezzo diverso); la variazione di oggi si mostra solo se il prezzo è delle ultime 20 ore
          const qf = quotes[inst.symbol];
          if (qf?.fallback && history.closesEur?.length) {
            const last = history.closesEur.at(-1);
            const ratio = qf.priceEur / last;
            if (!(ratio > 0.65 && ratio < 1.5)) quotes[inst.symbol] = { symbol: inst.symbol, currency: 'EUR', price: last, priceEur: last, changePct: null, marketTime: history.timestamps.at(-1) };
            else if (!(qf.marketTime && Date.now() / 1000 - qf.marketTime < 20 * 3600)) qf.changePct = null;
          }
          const q = quotes[inst.symbol];
          if (q) {
            const recent = await recentEur(histSym).catch(() => null);
            q.perf = performanceFrom(dailyFixes && recent ? repairDaily(recent, dailyFixes) : recent, q.priceEur);
          }
          data.set(inst.symbol, { history: histTr, fundamentals, comp: comp?.holdings?.length ? comp : null });
        } catch (e) {
          results[inst.symbol] = { error: e.message };
          console.warn(`! ${inst.symbol}: ${e.message}`);
        }
      }
    }),
  );
  if (staleQuotes) console.log(`Quotazioni ferme sostituite con l'ultima chiusura dello storico: ${staleQuotes}`);
  if (histFallback) console.log(`Storici dalla fonte di riserva (LS Exchange non li fornisce ai server): ${histFallback}`);
  if (repair.checked) console.log(`Storici con salti sospetti confrontati con la seconda fonte: ${repair.checked}; corretti ${repair.fixed} salti in ${repair.instruments} strumenti; non verificabili ${repair.unknown} strumenti`);
  if (staleCount) console.log(`Strumenti senza prezzo recente (fermi da oltre ${STALE_DAYS} giorni): ${staleCount}`);
  // 1a) fondi di fondi: le partecipazioni sono altri ETF → si scende ai titoli sottostanti
  for (const d of data.values()) {
    if (!d.comp) continue;
    const ex = await expandFundOfFunds(d.comp, (sym) => holdings(sym));
    if (ex) d.comp = ex;
  }
  // 1b) stime degli analisti per le partecipazioni degli ETF (look-through): si riusano quelle già
  // scaricate per gli strumenti dell'elenco, le altre si scaricano (prima le più pesanti nei fondi)
  const bySymbol = new Map();
  for (const inst of instruments) {
    const f = data.get(inst.symbol)?.fundamentals;
    if (f && !f.error) bySymbol.set(inst.outlookSymbol || inst.symbol, f);
  }
  const weightOf = new Map();
  for (const d of data.values()) for (const h of d.comp?.holdings || []) if (!bySymbol.has(h.symbol)) weightOf.set(h.symbol, (weightOf.get(h.symbol) || 0) + h.weight);
  const missing = [...weightOf.keys()].sort((a, b) => weightOf.get(b) - weightOf.get(a)).slice(0, MAX_HOLDING_LOOKUPS);
  let j = 0;
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (j < missing.length) {
        const sym = missing[j++];
        const f = await outlook(sym).catch(() => null);
        if (f && !f.error) bySymbol.set(sym, f);
      }
    }),
  );
  for (const inst of instruments) {
    const d = data.get(inst.symbol);
    if (!d) continue;
    if (d.comp) d.fundamentals = { ...(d.fundamentals || {}), lookThrough: lookThrough(d.comp, bySymbol) };
    onData?.(inst, d.history, d.fundamentals);
  }
  // 2) prospettive di crescita del mercato azionario (dalle azioni con stime, pesate per capitalizzazione)
  const mkt = marketFundamentals(instruments.filter((x) => x.type === 'stock').map((x) => data.get(x.symbol)?.fundamentals), DEFAULT_SETTINGS.outlook);
  // 3) previsioni: funzione pura dei dati in ingresso (storico, prezzo, evidenze) → stesso ingresso, stesso risultato
  const compute = (inst, d, priceEur) => {
    const hist = applyLivePrice(d.history, priceEur);
    const mom = momentumStats(hist.closesEur);
    const r = analyze({ instrument: inst, history: hist, benchmark, cryptoBenchmark, fundamentals: d.fundamentals, holdings: d.fundamentals?.lookThrough, market: mkt?.expected, marketGrowth: mkt?.growth }, DEFAULT_SETTINGS);
    return tableResult(r.sim.ok ? { ...r, mom } : { error: r.sim.reason, estimate: r.estimate, mom });
  };
  // Nei giri successivi dello stesso processo (dati live) la previsione si ricalcola solo se cambiano i dati in ingresso: storico,
  // evidenze, contesto di mercato, oppure prezzo oltre lo 0,3% da quello usato. Giro rapido e classifiche stabili; ogni previsione
  // resta legata al prezzo con cui è stata calcolata (pricedAt), con cui la verifica la ricalcola.
  const ctx = fnv(JSON.stringify([mkt?.expected ?? null, mkt?.growth ?? null, benchmark?.closesEur?.length ?? 0, benchmark?.closesEur?.at(-1) ?? null, cryptoBenchmark?.closesEur?.at(-1) ?? null]));
  const inputKey = (d) => {
    const c = d.history.closesEur || [];
    let sum = 0;
    for (let k = 0; k < c.length - 1; k++) sum += c[k];
    return `${ctx}|${c.length}|${sum}|${fnv(JSON.stringify(d.fundamentals ?? null))}`;
  };
  let reused = 0;
  const forecast = (inst, d) => {
    const price = quotes[inst.symbol]?.priceEur ?? null;
    const key = inputKey(d);
    const m = memo.get(inst.symbol);
    if (m && m.key === key && (m.price === price || (m.price > 0 && price > 0 && Math.abs(price / m.price - 1) <= PRICE_TOL))) {
      reused++;
      return m.result;
    }
    const result = compute(inst, d, price);
    memo.set(inst.symbol, { key, price, result });
    return result;
  };
  // ricalcolo da zero con gli stessi dati (stesso prezzo) della previsione pubblicata: usato dalla verifica di riproducibilità
  const recompute = (inst, d) => compute(inst, d, memo.get(inst.symbol)?.price ?? quotes[inst.symbol]?.priceEur ?? null);
  const pricedAt = (inst) => memo.get(inst.symbol)?.price ?? quotes[inst.symbol]?.priceEur ?? null;
  for (const inst of instruments) {
    if (inst.source === 'radar') {
      const estimate = radarEstimate({ instrument: inst, vol: inst.radarVol, market: mkt?.expected, settings: DEFAULT_SETTINGS, mom: inst.radarMom });
      results[inst.symbol] = tableResult({ error: 'Nessun dato di mercato disponibile (strumento dal dataset radar)', estimate });
      continue;
    }
    const d = data.get(inst.symbol);
    if (!d) continue;
    try {
      results[inst.symbol] = { ...forecast(inst, d) }; // copia: i dati del fondo aggiunti dopo non entrano nella memoria
      ok++;
    } catch (e) {
      results[inst.symbol] = { error: e.message };
    }
  }
  // 3a) VERIFICA a ogni aggiornamento (lib/verify.js): riproducibilità, validità dei numeri, dati, modello
  if (reused) console.log(`Previsioni riutilizzate (dati in ingresso invariati): ${reused} su ${ok}`);
  let vm = await verifyMetrics({ instruments, data, quotes, results, recompute, pricedAt, staleCount });
  // RIPARAZIONE AUTOMATICA: gli strumenti con numeri non validi o con calcolo non riproducibile vengono esclusi subito (restano
  // senza previsione, con il motivo) e la verifica si ripete: un singolo dato sbagliato non blocca né sporca la pubblicazione.
  const quarantined = [];
  if (vm.reproMismatch.length || vm.invalid.length) {
    const bad = new Set(vm.invalid);
    if (vm.reproMismatch.length) {
      // il campione ha trovato una differenza: il ricalcolo si estende a tutti gli strumenti
      for (const inst of instruments) {
        const d = data.get(inst.symbol);
        const r0 = results[inst.symbol];
        if (!d || !r0 || r0.error) continue;
        let again = null;
        try { again = recompute(inst, d); } catch { /* differenza */ }
        if (outputHash(r0) !== outputHash(again)) bad.add(inst.symbol);
      }
    }
    for (const sym of bad) {
      results[sym] = { error: 'Escluso dalla verifica automatica: dati o calcolo non validi' };
      quarantined.push(sym);
      ok--;
    }
    console.log(`Riparazione automatica: ${quarantined.length} strumenti esclusi (${quarantined.slice(0, 10).join(', ')})`);
    vm = await verifyMetrics({ instruments, data, quotes, results, recompute, pricedAt, staleCount });
  }
  // 3a-bis) stabilità e coerenza della volatilità (lib/verify.js). La memoria dell'aggiornamento precedente sta nella cache
  // (stesso modello: se cambiano i parametri il confronto riparte); si aggiorna solo quando l'aggiornamento è pubblicabile.
  const volNow = {};
  const volItems = [];
  for (const inst of instruments) {
    const r = results[inst.symbol];
    const d = data.get(inst.symbol);
    if (!d || !r || r.error || inst.type === 'crypto' || !(r.forward?.vol > 0)) continue;
    volNow[inst.symbol] = [r.forward.vol, d.history?.closesEur?.length ?? 0];
    if (!inst.leveraged) volItems.push({ symbol: inst.symbol, vol: r.forward.vol, real: r.sim?.vol3y ?? r.sim?.vol1y ?? null });
  }
  const modelKey = fnv(JSON.stringify(DEFAULT_SETTINGS)) + '|' + VERIFY_REV;
  const before = peek('verify_prev')?.value;
  const verify = summarize({ ...vm, quarantined, lsDown: lsDown(), fallbackQuotes, stability: before?.key === modelKey ? stability(before.vols, volNow) : null, volCoherence: volCoherence(volItems), repair, histFallback });
  if (verify.status !== 'fail') putIfNewer('verify_prev', Date.now(), { key: modelKey, vols: volNow });
  console.log(`Verifica: ${verify.status.toUpperCase()} — ${verify.checks.map((c) => `${c.id}:${c.level}`).join(' ')}`);
  for (const c of verify.checks) if (c.level !== 'ok') console.log(`  [${c.level}] ${c.label}: ${c.text}`);
  // 3b) ogni strumento deve essere utilizzabile nel portafoglio (anche per gli orizzonti brevi, 7-90 giorni): senza
  // previsione né stima dallo storico si usa la volatilità del dataset radar o, in ultima istanza, quella tipica della categoria
  for (const inst of instruments) {
    const r = results[inst.symbol];
    if (r && !r.error) continue;
    if (r?.estimate) continue;
    const opts = { instrument: inst, market: mkt?.expected, settings: DEFAULT_SETTINGS };
    const estimate = (Number.isFinite(inst.radarVol) ? radarEstimate({ ...opts, vol: inst.radarVol, mom: inst.radarMom }) : null) ?? priorEstimate(opts);
    if (estimate && inst.radarMom && !estimate.mom) estimate.mom = inst.radarMom;
    results[inst.symbol] = { ...(r || { error: 'Nessun dato di mercato disponibile' }), estimate };
  }
  // 4) dati del fondo per l'«imbuto» (TER da Yahoo; patrimonio e TER da justETF per gli indici globali puri)
  // tutti gli ETF (fase 1 dell'algoritmo Max Growth: patrimonio ≥ 500 mln); prima gli indici globali puri
  const pure = instruments.filter((x) => x.type === 'etf' && x.isin && results[x.symbol] && !results[x.symbol].error).sort((a, b) => Number(purityOk(b.name)) - Number(purityOk(a.name)));
  let k = 0;
  await Promise.all(
    Array.from({ length: 3 }, async () => {
      while (k < pure.length) {
        const inst = pure[k++];
        const fi = await fundInfo(inst.isin).catch(() => null);
        if (fi && !fi.error) results[inst.symbol].fund = { ...(results[inst.symbol].fund || {}), ...(fi.aum ? { aum: fi.aum } : {}), ...(Number.isFinite(fi.ter) ? { ter: fi.ter } : {}) };
      }
    }),
  );
  for (const inst of instruments) {
    const comp = data.get(inst.symbol)?.comp;
    const r = results[inst.symbol];
    if (!r || r.error || inst.type !== 'etf' || !Number.isFinite(comp?.ter)) continue;
    // TER di Yahoo quando justETF non lo fornisce
    if (!Number.isFinite(r.fund?.ter) && comp.ter >= 0.0003 && comp.ter < 0.03) r.fund = { ...(r.fund || {}), ter: comp.ter };
  }
  // Strumenti «caldi» per il prossimo giro (quotazione a ogni giro): a leva, grandi società e grandi fondi, forti movimenti di oggi
  const hot = new Set();
  for (const inst of instruments) {
    if (!isLsSymbol(px(inst))) continue;
    const r = results[inst.symbol];
    const q = quotes[inst.symbol];
    // la lista principale (classifiche e vademecum) è sempre «calda»
    if (inst.priceSymbol || inst.leveraged || r?.forward?.mcap >= 5e9 || r?.fund?.aum?.value >= 3e8 || Math.abs(q?.changePct ?? 0) >= 0.02) hot.add(px(inst));
  }
  setHotQuotes(hot);
  const slimQuotes = Object.fromEntries(Object.entries(quotes).map(([k, q]) => [k, tableQuote(q)]));
  return { instruments, quotes: slimQuotes, results, ok, market: mkt, verify, key: JSON.stringify(DEFAULT_SETTINGS), generatedAt: new Date().toISOString() };
}

// Controlli eseguiti a ogni aggiornamento dei dati; l'esito è pubblicato con i dati e mostrato nell'app.
async function verifyMetrics({ instruments, data, quotes, results, recompute, pricedAt, staleCount }) {
  const now = Date.now() / 1000;
  const withData = instruments.filter((i) => data.has(i.symbol) && results[i.symbol] && !results[i.symbol].error);
  // 1) riproducibilità: ricalcolo di un campione con gli stessi dati → risultato identico
  const reproMismatch = [];
  const samples = [];
  const repro = rotatingSample(withData, 60);
  for (const inst of repro) {
    const d = data.get(inst.symbol);
    let again = null;
    try { again = recompute(inst, d); } catch { /* differenza segnalata sotto */ }
    const a = outputHash(results[inst.symbol]);
    const b = outputHash(again);
    if (a !== b) reproMismatch.push(inst.symbol);
    if (samples.length < 5) samples.push({ symbol: inst.symbol, isin: inst.isin || null, inputs: fingerprint(d.history, pricedAt(inst)), output: a });
  }
  // 2) numeri validi
  const invalid = withData.filter((i) => resultInvalid(results[i.symbol])).map((i) => i.symbol);
  // 3) dati: quotazioni recenti e prezzo coerente con lo storico
  let stale = 0;
  let priceMismatch = 0;
  const nonCrypto = withData.filter((i) => i.type !== 'crypto');
  for (const inst of nonCrypto) {
    const h = data.get(inst.symbol).history;
    if (now - (h.timestamps?.at(-1) || 0) > 10 * 86400) stale++;
    const p = quotes[inst.symbol]?.priceEur;
    const last = h.closesEur?.at(-1);
    if (p > 0 && last > 0 && Math.abs(p / last - 1) > (inst.leveraged ? 0.8 : 0.4)) priceMismatch++;
  }
  // confronto con LS Exchange su un campione che ruota (strumenti con prezzi da un'altra fonte)
  const other = rotatingSample(nonCrypto.filter((i) => i.isin && !isLsSymbol(i.priceSymbol || i.symbol)), 20);
  let lsCompared = 0;
  const lsDeviating = [];
  for (const inst of other) {
    try {
      const ls = await lsSearch(inst.isin);
      if (!ls?.id) continue;
      const lq = await lsQuote(lsSymbol(ls.id));
      const p = quotes[inst.symbol]?.priceEur;
      if (!(lq?.priceEur > 0) || !(p > 0)) continue;
      lsCompared++;
      if (Math.abs(p / lq.priceEur - 1) > 0.03) lsDeviating.push(inst.symbol);
    } catch { /* LS non raggiungibile: campione più piccolo */ }
  }
  // 4) modello: copertura degli intervalli al 90% nelle ultime 4 settimane (azioni ed ETF non a leva)
  const coverage = intervalCoverage(nonCrypto.filter((i) => !i.leveraged).map((i) => data.get(i.symbol).history), 4);
  return { reproChecked: repro.length, reproMismatch, total: nonCrypto.length, invalid, stale, excluded: staleCount, priceMismatch, lsCompared, lsDeviating, coverage, samples };
}
