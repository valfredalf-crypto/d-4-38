// Segnali specifici per il portafoglio dell'utente: confronta le posizioni con i dati live e i segnali di mercato per generare
// notifiche di vendita, acquisto e riallocazione PRECISE con percentuali e importi mirati a massimizzare il guadagno netto.
import { GROUPS, dropping, declining, overpriced, surging, steady, realGain, goodPrice, tradable, stretch, SIG, LIVE, dataOf, DATA_LABELS, stampOf } from '../public/js/signals.js';

const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const pc = (x, d = 1) => (fin(x) ? `${x >= 0 ? '+' : '−'}${Math.abs(x * 100).toFixed(d).replace('.', ',')}%` : 'n.d.');
const money = (x) => `${x.toLocaleString('it-IT', { useGrouping: 'always', minimumFractionDigits: 2, maximumFractionDigits: x < 10 ? 3 : 2 })} €`;
const pct = (x) => `${Math.round(x * 100)}%`;

// Percentuale da vendere in base al tipo di segnale
function sellFraction(v, c) {
  if (dropping(v, c)) return 1.00;      // calo forte oggi: vendi tutto
  if (declining(v, c)) return 0.50;     // calo atteso: vendi metà
  if (overpriced(v, c)) return 0.30;    // prezzo alto: prendi profitto parziale
  return 0;
}

// Guadagno netto reale stimato su 5 anni per 1 € investito
function gainScore(v) {
  const g = realGain(v);
  return fin(g) ? g : 0;
}

// Distribuzione ottimale del capitale fra candidati (proporzionale al gain atteso)
function allocate(capital, candidates) {
  const scores = candidates.map((v) => Math.max(gainScore(v), 0.001));
  const total = scores.reduce((a, b) => a + b, 0);
  return candidates.map((v, i) => ({
    v,
    amount: (capital * scores[i]) / total,
    fraction: scores[i] / total,
    gainPct: gainScore(v),
  }));
}

/**
 * Valuta il portafoglio rispetto ai segnali live e restituisce notifiche precise con riallocazioni ottimali.
 * @param {Object} portfolio — { holdings: [{ isin, name, amount }], capital, at }
 * @param {Array} views — strumenti con i dati live (da buildViews)
 * @param {Object} state — stato precedente delle notifiche portfolio { notified: { key: giorno } }
 * @param {Object} opts — { c: regole LIVE, now }
 * @returns {{ messages: Array, state: Object }}
 */
export function evaluatePortfolio(portfolio, views, state = {}, { c = LIVE, now = Date.now() } = {}) {
  if (!portfolio?.holdings?.length) return { messages: [], state };
  const today = new Date(now).toISOString().slice(0, 10);
  const notified = { ...state.notified };
  const byIsin = new Map();
  for (const v of views) {
    if (v.isin) byIsin.set(v.isin.toUpperCase(), v);
  }
  const total = portfolio.holdings.reduce((a, h) => a + (h.amount || 0), 0) || 1;
  const messages = [];

  // ── 1. Identifica posizioni da ridurre ───────────────────────────────────────
  const toSell = [];
  for (const h of portfolio.holdings) {
    const id = (h.isin || '').toUpperCase();
    if (!id || !(h.amount > 0)) continue;
    const v = byIsin.get(id);
    if (!v) continue;
    const frac = sellFraction(v, c);
    if (frac > 0) {
      toSell.push({ h, v, frac, sellAmount: h.amount * frac });
    }
  }

  // ── 2. Identifica i migliori candidati da acquistare ────────────────────────
  const heldIsins = new Set(portfolio.holdings.map((h) => (h.isin || '').toUpperCase()));
  const candidates = views
    .filter((v) => v.isin && !heldIsins.has(v.isin.toUpperCase()) && (surging(v, c) || steady(v, c)))
    .map((v) => ({ v, gain: gainScore(v) }))
    .filter((x) => x.gain > 0.03)
    .sort((a, b) => b.gain - a.gain)
    .slice(0, 3)
    .map((x) => x.v);

  // ── 3. Notifiche di RIALLOCAZIONE (vendi A → compra B) ─────────────────────
  if (toSell.length > 0 && candidates.length > 0) {
    const totalSellAmount = toSell.reduce((a, x) => a + x.sellAmount, 0);
    const allocs = allocate(totalSellAmount, candidates);
    const keyRe = `pf-realloc-${today}-${toSell.map((x) => x.h.isin).join(',')}`;

    if (!notified[keyRe]) {
      // Costruisci dettaglio vendite
      const sellLines = toSell.map((x) => {
        const icon = dropping(x.v, c) ? '🔴' : '🔻';
        const lossEst = fin(x.v.hW) ? Math.round(x.h.amount * x.v.hW) : null;
        const lossStr = lossEst != null ? ` (perdita stimata ${Math.abs(lossEst).toLocaleString('it-IT')} €)` : '';
        return `${icon} Vendi ${pct(x.frac)} di ${x.h.name || x.v.name} → ${money(x.sellAmount)}${lossStr}`;
      });

      // Costruisci dettaglio acquisti
      const buyLines = allocs.map((a) => {
        const gain5y = pc(a.gainPct);
        return `📈 Acquista ${money(a.amount)} di ${a.v.name} (${a.v.isin}) · guadagno netto 5a: ${gain5y}`;
      });

      // Stima guadagno netto dalla riallocazione
      const gainFromBuys = allocs.reduce((s, a) => s + a.amount * a.gainPct, 0);
      const lossFromSells = toSell.reduce((s, x) => {
        const hW = fin(x.v.hW) ? x.v.hW : 0;
        return s + x.h.amount * Math.abs(Math.min(hW, 0));
      }, 0);
      const netGain = gainFromBuys - lossFromSells;

      messages.push({
        kind: 'realloc', cat: 'pf-realloc',
        tag: `pf-realloc-${toSell[0].v.symbol}`,
        priority: netGain + totalSellAmount * 0.01,
        title: `🔄 RIALLOCAZIONE OTTIMALE · Guadagno netto stimato: +${money(netGain)}`,
        body: [
          `Capitale da riallocare: ${money(totalSellAmount)}`,
          '',
          '📤 VENDI:',
          ...sellLines,
          '',
          '📥 ACQUISTA:',
          ...buyLines,
          '',
          `💰 Guadagno netto massimo stimato a 5 anni: +${money(netGain)}`,
          'Segnale dai prezzi live, non una garanzia.',
        ].join('\n'),
      });
      notified[keyRe] = today;
    }
  }

  // ── 4. Notifiche vendita singola (senza candidati di acquisto disponibili) ──
  for (const { h, v, frac, sellAmount } of toSell) {
    const id = (h.isin || '').toUpperCase();
    const key = `pf-sell-${id}`;
    if (notified[key] === today) continue;
    // Se già coperta da riallocazione, salta
    const keyRe = `pf-realloc-${today}-${toSell.map((x) => x.h.isin).join(',')}`;
    if (notified[keyRe]) continue;

    const icon = dropping(v, c) ? '🔴' : '🔻';
    const lossEst = fin(v.hW) ? Math.round(h.amount * v.hW) : null;
    messages.push({
      kind: 'sell', cat: 'pf-sell', symbol: v.symbol, isin: v.isin,
      tag: `pf-${v.symbol}`, priority: Math.abs(v.hW ?? 0) * h.amount,
      title: `${icon} PORTAFOGLIO · Vendi ${pct(frac)} di ${h.name || v.name}`,
      body: [
        `${icon} Vendi ${pct(frac)} di ${h.name || v.name} (${id}) → ${money(sellAmount)}`,
        `Hai ${money(h.amount)} (${pct(h.amount / total)} del portafoglio) in questo strumento.`,
        dropping(v, c) ? `Calo significativo: oggi ${pc(v.day)}, 1 sett. ${pc(v.hW)}${lossEst != null ? ` (−${Math.abs(lossEst).toLocaleString('it-IT')} €)` : ''}.` : `Calo atteso: oggi ${pc(v.day)}, 1 sett. ${pc(v.hW)}, 1 mese ${pc(v.hM)}.`,
        candidates.length ? `Considera di riallocare su: ${candidates.slice(0, 2).map((c) => c.name).join(', ')}.` : 'Mantieni liquidità finché non emerge un candidato migliore.',
        'Segnale dai prezzi live, non una garanzia.',
      ].join('\n'),
    });
    notified[key] = today;
  }

  // ── 5. RAFFORZA posizioni in crescita già in portafoglio ───────────────────
  for (const h of portfolio.holdings) {
    const id = (h.isin || '').toUpperCase();
    if (!id || !(h.amount > 0)) continue;
    const v = byIsin.get(id);
    if (!v) continue;
    const key = `pf-buy-${id}`;
    if (notified[key] === today) continue;
    const share = h.amount / total;
    if ((surging(v, c) || steady(v, c)) && share < 0.30) {
      const gain = realGain(v);
      if (!fin(gain) || gain <= 0.05) continue;
      // Quanto aggiungere: fino al 30% del portafoglio totale o max 1× la posizione attuale
      const addMax = Math.min(total * 0.30 - h.amount, h.amount);
      if (addMax <= 0) continue;
      messages.push({
        kind: 'buy', cat: 'pf-buy', symbol: v.symbol, isin: v.isin,
        tag: `pf-${v.symbol}`, priority: gain * h.amount,
        title: `📈 PORTAFOGLIO · Rafforza: ${h.name || v.name}`,
        body: [
          `📈 ${surging(v, c) ? 'Forte rialzo oggi' : 'Rialzo stabile'}: oggi ${pc(v.day)}, 1 sett. ${pc(v.hW)}, 1 mese ${pc(v.hM)}.`,
          `Hai ${money(h.amount)} (${pct(share)} del portafoglio). Puoi aggiungere fino a ${money(addMax)} per massimizzare l'esposizione.`,
          `Guadagno netto reale stimato a 5 anni: ${pc(gain)}.`,
          goodPrice(v, c) ? '✅ Prezzo conveniente: buon momento per rafforzare.' : '⚠️ Prezzo nella media: valuta se aspettare un ribasso.',
          'Segnale dai prezzi live, non una garanzia.',
        ].join('\n'),
      });
      notified[key] = today;
    }
  }

  // ── 6. NUOVO ACQUISTO (non in portafoglio, top 3 per guadagno) ─────────────
  for (const v of candidates) {
    const key = `pf-new-${v.isin}`;
    if (notified[key] === today) continue;
    const keyRe = `pf-realloc-${today}-${toSell.map((x) => x.h.isin).join(',')}`;
    if (notified[keyRe]) continue; // già coperto dalla riallocazione
    const gain = gainScore(v);
    messages.push({
      kind: 'realloc', cat: 'pf-realloc', symbol: v.symbol, isin: v.isin,
      tag: `pf-new-${v.symbol}`, priority: gain * 1000,
      title: `🆕 PORTAFOGLIO · Aggiungi: ${v.name}`,
      body: [
        `${surging(v, c) ? '🚀 Forte rialzo oggi' : '📈 Rialzo stabile'}: oggi ${pc(v.day)}, 1 sett. ${pc(v.hW)}, 1 mese ${pc(v.hM)}.`,
        `Guadagno netto reale stimato a 5 anni: ${pc(gain)}. Non hai ancora ${v.name} (${v.isin}) in portafoglio.`,
        `Considera di allocare il ${pct(Math.min(0.10, (1 - portfolio.holdings.length * 0.10)))} del portafoglio (${money(total * Math.min(0.10, (1 - portfolio.holdings.length * 0.10)))}) su questo strumento.`,
        'Segnale dai prezzi live, non una garanzia.',
      ].join('\n'),
    });
    notified[key] = today;
  }

  messages.sort((a, b) => (b.priority || 0) - (a.priority || 0));
  return { messages, state: { ...state, notified, at: now } };
}
