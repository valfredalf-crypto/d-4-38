// Segnali specifici per il portafoglio dell'utente: confronta le posizioni con i dati live e i segnali di mercato per generare
// notifiche di vendita, acquisto e riallocazione. Funzioni pure; i dati del portafoglio arrivano da data/cache/portafoglio.json
// (scritto dall'app quando il portafoglio cambia). Solo dati pubblici: nessun accesso al conto Trade Republic.
import { GROUPS, dropping, declining, overpriced, surging, steady, realGain, goodPrice, tradable, stretch, SIG, LIVE, dataOf, DATA_LABELS, stampOf } from '../public/js/signals.js';

const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const pc = (x, d = 1) => (fin(x) ? `${x >= 0 ? '+' : '−'}${Math.abs(x * 100).toFixed(d).replace('.', ',')}%` : 'n.d.');
const money = (x) => `${x.toLocaleString('it-IT', { useGrouping: 'always', minimumFractionDigits: 2, maximumFractionDigits: x < 10 ? 3 : 2 })} €`;

/**
 * Valuta il portafoglio rispetto ai segnali live e restituisce le notifiche da spedire.
 * @param {Object} portfolio — { holdings: [{ isin, name, amount }], capital, at }
 * @param {Array} views — strumenti con i dati live (da buildViews)
 * @param {Object} state — stato precedente delle notifiche portfolio { notified: { isin: giorno } }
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

  for (const h of portfolio.holdings) {
    const id = (h.isin || '').toUpperCase();
    if (!id || !(h.amount > 0)) continue;
    const v = byIsin.get(id);
    if (!v) continue;
    const share = h.amount / total;
    const nm = h.name || v.name || id;
    const key = `pf-${id}`;
    if (notified[key] === today) continue;

    // 1) VENDITA: la posizione in portafoglio sta calando significativamente
    if (dropping(v, c) || declining(v, c)) {
      const loss = fin(v.hW) ? Math.round(h.amount * v.hW) : null;
      const kind = dropping(v, c) ? 'fall' : 'expected';
      const icon = dropping(v, c) ? '🔴' : '🔻';
      messages.push({
        kind: 'sell', cat: 'pf-sell', symbol: v.symbol, isin: v.isin,
        tag: `pf-${v.symbol}`, priority: Math.abs(v.hW ?? 0) * h.amount,
        title: `${icon} PORTAFOGLIO · Vendi: ${nm}`,
        body: `Hai ${money(h.amount)} (${pc(share, 0)} del portafoglio) in ${nm} (${id}).\n${icon} ${kind === 'fall' ? 'Calo significativo' : 'Calo atteso'}: oggi ${pc(v.day)}, 1 sett. ${pc(v.hW)}${loss != null ? ` (${loss < 0 ? '−' : '+'}${Math.abs(loss).toLocaleString('it-IT')} €)` : ''}, 1 mese ${pc(v.hM)}.\nConsiglio: vendi e riallocalo sugli strumenti in crescita.\nSegnale dai prezzi live, non una garanzia.`,
      });
      notified[key] = today;
      continue;
    }

    // 2) PREZZO SCONVENIENTE: non comprare di più, valuta di alleggerire
    if (overpriced(v, c) && share > 0.15) {
      messages.push({
        kind: 'warn', cat: 'pf-pricey', symbol: v.symbol, isin: v.isin,
        tag: `pf-${v.symbol}`, priority: (stretch(v) ?? 0) * h.amount,
        title: `🟠 PORTAFOGLIO · Prezzo alto: ${nm}`,
        body: `Hai ${money(h.amount)} (${pc(share, 0)}) in ${nm} (${id}).\n🟠 Prezzo ${pc(stretch(v), 0)} sopra la media a 90 gg: non comprare di più.\n${share > 0.3 ? 'Concentrazione elevata: valuta di alleggerire e diversificare.' : 'Valuta di prendere profitto parziale.'}\nSegnale dai prezzi live, non una garanzia.`,
      });
      notified[key] = today;
      continue;
    }

    // 3) OCCASIONE DI ACQUISTO: la posizione sta salendo forte ed è ancora conveniente
    if ((surging(v, c) || steady(v, c)) && share < 0.3) {
      const gain = realGain(v);
      if (fin(gain) && gain > 0.05) {
        messages.push({
          kind: 'buy', cat: 'pf-buy', symbol: v.symbol, isin: v.isin,
          tag: `pf-${v.symbol}`, priority: gain * h.amount,
          title: `📈 PORTAFOGLIO · Rafforza: ${nm}`,
          body: `Hai ${money(h.amount)} (${pc(share, 0)}) in ${nm} (${id}).\n📈 ${surging(v, c) ? 'Forte rialzo oggi' : 'Rialzo stabile'}: oggi ${pc(v.day)}, 1 sett. ${pc(v.hW)}, 1 mese ${pc(v.hM)}.\nGuadagno netto reale a 5 anni: ${pc(gain)}. Prezzo conveniente: si può rafforzare la posizione.\nSegnale dai prezzi live, non una garanzia.`,
        });
        notified[key] = today;
      }
    }
  }

  // 4) RIALLOCAZIONE: strumenti da comprare che NON sono in portafoglio (top 3 per guadagno atteso)
  const heldIsins = new Set(portfolio.holdings.map((h) => (h.isin || '').toUpperCase()));
  const candidates = views
    .filter((v) => v.isin && !heldIsins.has(v.isin.toUpperCase()) && (surging(v, c) || steady(v, c)))
    .map((v) => ({ v, gain: realGain(v) }))
    .filter((x) => fin(x.gain) && x.gain > 0.05)
    .sort((a, b) => b.gain - a.gain)
    .slice(0, 3);

  for (const { v } of candidates) {
    const key = `pf-new-${v.isin}`;
    if (notified[key] === today) continue;
    messages.push({
      kind: 'realloc', cat: 'pf-realloc', symbol: v.symbol, isin: v.isin,
      tag: `pf-new-${v.symbol}`, priority: realGain(v) * 1000,
      title: `🔄 PORTAFOGLIO · Nuovo acquisto: ${v.name}`,
      body: `Non hai ${v.name} (${v.isin}) in portafoglio.\n${surging(v, c) ? '🚀 Forte rialzo oggi' : '📈 Rialzo stabile'}: oggi ${pc(v.day)}, 1 sett. ${pc(v.hW)}, 1 mese ${pc(v.hM)}.\nGuadagno netto reale a 5 anni: ${pc(realGain(v))}. Prezzo conveniente: vale la pena aggiungerlo.\nSegnale dai prezzi live, non una garanzia.`,
    });
    notified[key] = today;
  }

  messages.sort((a, b) => (b.priority || 0) - (a.priority || 0));
  return { messages, state: { ...state, notified, at: now } };
}
