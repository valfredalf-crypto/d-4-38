// Riepilogo a ogni aggiornamento: i primi 5 strumenti di ogni sezione del vademecum
// (azioni da comprare, ETF da comprare, azioni da vendere, ETF da vendere, breve orizzonte).
// Funzioni pure (nessun accesso a pagina o rete): l'app le chiama con i valori già calcolati dal modello.
// Sono stime del modello, non raccomandazioni: l'app non compra e non vende mai da sola.

export const DIGEST_N = 5;
export const DIGEST_MS = 15 * 60e3;
export const DIGEST_MIN_PCT = 0.85; // aderenza al vademecum che dà la precedenza in classifica
export const DIGEST_SECTIONS = [
  { key: 'vmBuyStock', label: 'Azioni da comprare', side: 'buy', gainLabel: 'a 5 anni' },
  { key: 'vmBuyEtf', label: 'ETF da comprare', side: 'buy', gainLabel: 'a 5 anni' },
  { key: 'vmSellStock', label: 'Azioni da vendere', side: 'sell', gainLabel: 'a 5 anni' },
  { key: 'vmSellEtf', label: 'ETF da vendere', side: 'sell', gainLabel: 'a 5 anni' },
  { key: 'vmBuyShort', label: 'Breve orizzonte: da comprare', side: 'buy', gainLabel: 'a 90 giorni' },
  { key: 'vmSellShort', label: 'Breve orizzonte: da vendere', side: 'sell', gainLabel: 'a 90 giorni', showIn: 'vmBuyShort' },
];

const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const signed = (x, d = 1) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${(Math.abs(x) * 100).toFixed(d).replace('.', ',')}%`;
const hm = (t) => new Date(t).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
const cmp = (a, b) => (a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0);

/**
 * items: [{ symbol, isin, name, gain, p, score, include }] con gain = netto più probabile in frazione del capitale,
 * score = punteggio di aderenza (acquisto) o dei segnali di vendita (peso), include = supera i controlli di ingresso della sezione.
 * Acquisto: prima chi ha aderenza al vademecum di almeno l'85%, poi guadagno atteso più alto. Vendita: segnali più forti, a parità previsione peggiore.
 */
export function rankTop(items, side = 'buy', n = DIGEST_N) {
  const ok = (items || []).filter((x) => x && x.symbol && x.include && fin(x.gain));
  const sc = (x) => (fin(x.score) ? x.score : 0);
  const hi = (x) => (fin(x.pct) && x.pct >= DIGEST_MIN_PCT ? 1 : 0); // prima chi ha aderenza elevata, poi il guadagno
  return (side === 'sell'
    ? ok.sort((a, b) => sc(b) - sc(a) || a.gain - b.gain || cmp(a, b))
    : ok.filter((x) => x.gain > 0).sort((a, b) => hi(b) - hi(a) || b.gain - a.gain || sc(b) - sc(a) || cmp(a, b))
  ).slice(0, n);
}

const short = (s, n = 18) => {
  const t = String(s || '').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
};
const line = (list) => (list.length ? list.map((x, k) => `${k + 1}. ${short(x.name || x.symbol)} ${signed(x.gain)}`).join(' · ') : 'nessuno strumento supera ora i controlli');

/** sections: [{ key, label, side, gainLabel, top }] → una notifica per sezione, una per ogni fascia di 15 minuti. */
export function digestAlerts(sections, now = Date.now()) {
  const slot = Math.floor(now / DIGEST_MS);
  return (sections || []).map((s) => ({
    key: `dg:${s.key}:${slot}`,
    symbol: `digest:${s.key}`,
    section: s.key,
    level: 'digest',
    icon: s.side === 'sell' ? '🔴' : '🟢',
    title: `${s.label}: primi 5 (${hm(now)})`,
    text: `Netto più probabile ${s.gainLabel}. ${line(s.top)}. Stime del modello, non raccomandazioni.`,
    body: line(s.top),
    showIn: s.showIn || s.key,
    top: s.top,
  }));
}
