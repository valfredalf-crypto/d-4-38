// Scrittura di percentuali e importi in euro, uguale in tutta l'app e nei testi delle celle. Funzioni pure (niente pagina):
// si provano in node.
const nf2 = new Intl.NumberFormat('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const nf4 = new Intl.NumberFormat('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 6 });

/** Importo intero in euro, con il punto delle migliaia anche a 4 cifre: «1.234 €». */
export const eur0 = (x) => String(Math.round(x)).replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ' €';

/** Percentuale: «12,3%»; con `sign` il «+» davanti ai valori positivi; «–» se il dato manca. */
export function pct(x, sign = false, digits = 1) {
  if (x == null || !Number.isFinite(x)) return '–';
  const s = (x * 100).toLocaleString('it-IT', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return (sign && x > 0 ? '+' : '') + s + '%';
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
