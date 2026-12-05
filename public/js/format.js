// Scrittura di percentuali e importi in euro, uguale in tutta l'app e nei testi delle celle. Funzioni pure (niente pagina):
// si provano in node.
const nf2 = new Intl.NumberFormat('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const nf4 = new Intl.NumberFormat('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 6 });

/** Importo intero in euro, con il punto delle migliaia anche a 4 cifre: «1.234 €». */
export const eur0 = (x) => String(Math.round(x)).replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ' €';

/**
 * Importo intero in euro con il segno: «+1.960 €», «−2.895 €» (segno meno tipografico, punto delle migliaia come eur0).
 * Il segno si decide sul valore arrotondato: un importo che arrotondato vale zero è «0 €», mai «−0 €» o «+0 €». «–» se manca.
 */
export function eurSigned(x) {
  if (x == null || !Number.isFinite(x)) return '–';
  const n = Math.round(Math.abs(x));
  return `${n === 0 ? '' : x > 0 ? '+' : '−'}${eur0(n)}`;
}

/** Classe di colore di un importo in euro scritto con eurSigned: nessun colore se arrotondato vale 0 €. */
export function signClass(x) {
  if (x == null || !Number.isFinite(x) || Math.round(Math.abs(x)) === 0) return '';
  return x > 0 ? 'pos' : 'neg';
}

/** Percentuale: «12,3%»; con `sign` il «+» davanti ai valori positivi; «–» se il dato manca. */
export function pct(x, sign = false, digits = 1) {
  if (x == null || !Number.isFinite(x)) return '–';
  const s = (x * 100).toLocaleString('it-IT', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  if (!/[1-9]/.test(s)) return s.replace(/^[-−]/, '') + '%'; // arrotondata vale zero: «0,0%», senza segno (mai «-0,0%»)
  return (sign && x > 0 ? '+' : '') + s + '%';
}

/** Percentuale con il segno per le celle che mostrano anche importi in euro: stesso segno meno tipografico di eurSigned. */
export function pctSigned(x, digits = 1) {
  return pct(x, true, digits).replace(/^-/, '−');
}

/**
 * Righe sotto il valore grande delle celle «Più probabile»: percentuale e probabilità di guadagno, poi i due addendi del valore
 * (più probabile e perdite attese), ognuno su una riga sua. Le celle della tabella non vanno a capo: una riga sola con tutto
 * raddoppiava la larghezza della colonna e sul telefono si vedeva un periodo per schermata.
 * @param real       valore mostrato in frazione del capitale
 * @param p          probabilità di guadagno (0–1), null se non calcolabile
 * @param medianEur  netto più probabile in euro
 * @param lossEur    perdite attese in euro (≥ 0), null se non calcolabili
 */
export function netLines({ real, p = null, medianEur = null, lossEur = null } = {}) {
  const out = [`${pctSigned(real)}${p != null && Number.isFinite(p) ? ` · P ${pct(p, false, 0)}` : ''}`];
  if (lossEur != null && Number.isFinite(lossEur)) out.push(`più prob. ${eurSigned(medianEur)}`, `− perdite ${eur0(lossEur)}`);
  return out;
}

/** Prezzo in euro: due decimali da 1 € in su, fino a sei sotto 1 €; «–» se il dato manca. */
export function eur(x) {
  if (x == null || !Number.isFinite(x)) return '–';
  return (x >= 1 ? nf2 : nf4).format(x) + ' €';
}

/** Classe di colore dal segno: verde i positivi, rosso i negativi, nessuna per lo zero. */
export function cls(x) {
  return x > 0 ? 'pos' : x < 0 ? 'neg' : '';
}
