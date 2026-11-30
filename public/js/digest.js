// Riepilogo ogni 15 minuti: per ogni sezione i 5 strumenti migliori da comprare e i 5 peggiori.
// Funzioni pure (nessun accesso a pagina o rete): l'app le chiama con i valori già calcolati dal modello.
// Sono stime del modello, non raccomandazioni: l'app non compra e non vende mai da sola.

export const DIGEST_N = 5;
export const DIGEST_MS = 15 * 60e3;
export const DIGEST_SECTIONS = [
  { key: 'stock', label: 'Azioni', gainLabel: 'a 5 anni' },
  { key: 'etf', label: 'ETF', gainLabel: 'a 5 anni' },
  { key: 'etfShort', label: 'ETF a breve orizzonte', gainLabel: 'a 90 giorni' },
  { key: 'lev', label: 'ETF a leva', gainLabel: 'a 90 giorni' },
];

const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const signed = (x, d = 1) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${(Math.abs(x) * 100).toFixed(d).replace('.', ',')}%`;
const hm = (t) => new Date(t).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
const cmp = (a, b) => (a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0);

/**
 * items: [{ symbol, isin, name, gain, p, buy }] con gain = netto più probabile in frazione del capitale e
 * buy = lo strumento supera i controlli di acquisto della sezione.
 * Migliori: solo chi supera i controlli e ha guadagno atteso positivo, dal più alto. Peggiori: guadagno atteso più basso
 * (mai uno già tra i migliori).
 */
export function rankDigest(items, n = DIGEST_N) {
  const ok = (items || []).filter((x) => x && x.symbol && fin(x.gain));
  const best = ok
    .filter((x) => x.buy && x.gain > 0)
    .sort((a, b) => b.gain - a.gain || (fin(b.p) ? b.p : 0) - (fin(a.p) ? a.p : 0) || cmp(a, b))
    .slice(0, n);
  const inBest = new Set(best.map((x) => x.symbol));
  const worst = ok
    .filter((x) => !inBest.has(x.symbol))
    .sort((a, b) => a.gain - b.gain || cmp(a, b))
    .slice(0, n);
  return { best, worst };
}

const short = (s, n = 18) => {
  const t = String(s || '').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
};
const line = (list) => (list.length ? list.map((x) => `${short(x.name || x.symbol)} ${signed(x.gain)}`).join(' · ') : 'nessuno');

/**
 * sections: [{ key, label, gainLabel, best: [...], worst: [...] }] → una notifica per sezione, una per ogni controllo
 * di 15 minuti (chiave con la fascia oraria). `body` è il testo breve per la notifica del dispositivo.
 */
export function digestAlerts(sections, now = Date.now()) {
  const slot = Math.floor(now / DIGEST_MS);
  return (sections || []).map((s) => ({
    key: `dg:${s.key}:${slot}`,
    symbol: `digest:${s.key}`,
    section: s.key,
    level: 'digest',
    icon: '🏆',
    title: `${s.label}: 5 migliori e 5 peggiori (${hm(now)})`,
    text: `Netto più probabile ${s.gainLabel}. 🟢 Migliori: ${line(s.best)}. 🔴 Peggiori: ${line(s.worst)}. Stime del modello, non raccomandazioni.`,
    body: `🟢 ${line(s.best)}\n🔴 ${line(s.worst)}`,
    best: s.best,
    worst: s.worst,
  }));
}
