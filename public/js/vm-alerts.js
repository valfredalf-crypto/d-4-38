// Notifiche delle sezioni «da comprare» del vademecum: quali strumenti hanno ora il guadagno netto atteso più alto tra
// quelli con aderenza elevata, e quando uno strumento già segnalato mostra il segnale di vendita.
// Funzioni pure (nessun accesso a pagina o rete): l'app le chiama a ogni aggiornamento dei dati.
// Sono segnali del modello, non ordini né consigli personalizzati: l'app non compra e non vende mai da sola.

export const VM_TOP = 3; // strumenti segnalati per sezione
export const VM_MIN_PCT = 0.85; // aderenza minima per essere segnalati
export const VM_TRACK_DAYS = 90; // per quanto uno strumento segnalato resta sotto controllo per il segnale di vendita
export const VM_TRACK_MAX = 60;

const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const signed = (x, d = 1) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${(Math.abs(x) * 100).toFixed(d).replace('.', ',')}%`;
const pc = (x) => `${Math.round(x * 100)}%`;
const day = (t) => new Date(t).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit' });

/**
 * I primi `n` di una sezione «da comprare»: aderenza di almeno l'85%, in ordine di guadagno netto atteso (il più alto prima).
 * items: [{ symbol, isin, name, pct, passed, total, gain }] con gain = netto più probabile in frazione del capitale.
 */
export function vmTop(items, n = VM_TOP) {
  return (items || [])
    .filter((x) => x && fin(x.pct) && x.pct >= VM_MIN_PCT && fin(x.gain) && x.gain > 0)
    .sort((a, b) => b.gain - a.gain || b.pct - a.pct || (a.symbol < b.symbol ? -1 : 1))
    .slice(0, n);
}

/**
 * sections: [{ key, label, gainLabel, top: [{ symbol, isin, name, pct, passed, total, gain, p, more }] }]
 *   (gainLabel: «a 5 anni» o «a 90 giorni»; p: probabilità di guadagno su quell'orizzonte; more: testo in più, facoltativo).
 * tracked: { [symbol]: { name, isin, sellApp, sellDir, stillBuy, signals: [nomi brevi dei segnali accesi], pm6 } } = stato attuale
 *   degli strumenti segnalati nei controlli precedenti (sellApp: segnale di vendita dell'app; sellDir: previsione a 6 mesi
 *   oltre il 5% sotto il prezzo; stillBuy: supera ancora i controlli di base della sua sezione).
 * prev: { tops: { [key]: [symbol] }, tracked: { [symbol]: { at, key } } } dal controllo precedente (null la prima volta).
 * Restituisce { alerts, state }.
 */
export function evaluateVm(sections, tracked = {}, prev = null, now = Date.now()) {
  const date = new Date(now).toISOString().slice(0, 10);
  const alerts = [];
  const tops = {};
  const nextTracked = {};
  const labelOf = Object.fromEntries((sections || []).map((s) => [s.key, s.label]));
  // strumenti già segnalati e ancora nel periodo di controllo
  for (const [symbol, t] of Object.entries(prev?.tracked || {})) if (t && now - t.at < VM_TRACK_DAYS * 864e5) nextTracked[symbol] = t;

  // 1) acquisto: lo strumento entra tra i primi della sezione (una notifica al giorno per strumento e sezione)
  for (const s of sections || []) {
    const list = s.top || [];
    tops[s.key] = list.map((x) => x.symbol);
    const was = new Set(prev?.tops?.[s.key] || []);
    list.forEach((x, k) => {
      if (!nextTracked[x.symbol]) nextTracked[x.symbol] = { at: now, key: s.key };
      const nm = String(x.name || x.symbol).slice(0, 44);
      const isNew = !was.has(x.symbol);
      alerts.push({
        key: `vmb:${s.key}:${x.symbol}:${date}`,
        symbol: x.symbol,
        isin: x.isin || '',
        level: isNew ? 'buy' : 'top',
        icon: '🟢',
        title: `${nm}: ${k + 1}° in «${s.label}»`,
        text: `Guadagno netto atteso più alto della sezione tra gli strumenti con aderenza di almeno l’${pc(VM_MIN_PCT)}: netto più probabile ${signed(x.gain)} ${s.gainLabel}${fin(x.p) ? `, probabilità di guadagno ${pc(x.p)}` : ''} · aderenza al vademecum ${pc(x.pct)} (${x.passed}/${x.total} controlli)${x.more ? ` · ${x.more}` : ''}.${isNew && prev ? ' Nuovo tra i primi dall’ultimo controllo.' : ''} Stima del modello, non una raccomandazione.`,
      });
    });
  }

  // 2) vendita: uno strumento segnalato mostra ora il segnale di vendita, o non supera più i controlli
  for (const [symbol, t] of Object.entries(nextTracked)) {
    const c = tracked?.[symbol];
    if (!c) continue;
    const nm = String(c.name || symbol).slice(0, 44);
    const from = `Segnalato il ${day(t.at)} in «${labelOf[t.key] || 'sezione da comprare'}».`;
    const sig = c.signals?.length ? ` Segnali accesi: ${c.signals.slice(0, 5).join(', ')}.` : '';
    if (c.sellApp) {
      alerts.push({ key: `vms:${symbol}:${date}`, symbol, isin: c.isin || '', level: 'sell', icon: '🚨', title: `${nm}: segnale di vendita`, text: `${from} Ora il netto più probabile è zero o negativo e la probabilità di guadagno è sotto il 50%: è il segnale di vendita dell’app.${sig} Segnale del modello, non un ordine: la decisione resta tua.` });
    } else if (c.sellDir) {
      alerts.push({ key: `vmd:${symbol}:${date}`, symbol, isin: c.isin || '', level: 'warn', icon: '⚠️', title: `${nm}: calo previsto a 6 mesi`, text: `${from} Il prezzo più probabile a 6 mesi è ora ${fin(c.pm6) ? signed(c.pm6) : 'oltre il 5% sotto'} rispetto al prezzo attuale.${sig} Riapri la scheda.` });
    } else if (c.stillBuy === false && !Object.values(tops).some((l) => l.includes(symbol))) {
      alerts.push({ key: `vmo:${symbol}:${date}`, symbol, isin: c.isin || '', level: 'warn', icon: '⚠️', title: `${nm}: non supera più i controlli`, text: `${from} Non supera più i controlli di base del vademecum (direzione, probabilità di guadagno o netto positivo nel tempo).${sig} Riapri la scheda.` });
    }
  }

  // si tengono al massimo VM_TRACK_MAX strumenti sotto controllo: prima quelli in elenco adesso, poi i più recenti
  const inTop = new Set(Object.values(tops).flat());
  const kept = Object.entries(nextTracked)
    .sort((a, b) => (inTop.has(b[0]) ? 1 : 0) - (inTop.has(a[0]) ? 1 : 0) || b[1].at - a[1].at)
    .slice(0, VM_TRACK_MAX);
  return { alerts, state: { tops, tracked: Object.fromEntries(kept) } };
}
