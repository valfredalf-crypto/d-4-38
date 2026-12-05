// La regola «prezzi e variazioni di oggi = LS Exchange» sta in public/js/lsfresh.js: la usano l'app, la sentinella, il
// raccoglitore e il calcolo sui server. Qui in più la chiusura della seduta ricavata dallo storico giornaliero di LS già
// scaricato dal PC: funzione pura, non chiede nulla a LS Exchange e non sta nel percorso delle richieste (lib/ls.js).
export * from '../public/js/lsfresh.js';
import { FRESH, lsPoint, prevSessionDay, sessionOfDay } from '../public/js/lsfresh.js';

const MIN = 60e3;
const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const isWeekend = (day) => [0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay());

/**
 * Chiusura della seduta dallo storico giornaliero di LS, con il motivo quando non si può ricavare.
 * `hist` = voce salvata { at, value: { dTs, dCl } } (o già { at, dTs, dCl }); `session` = lsSession(adesso).
 * → { value, why }: `value` come una quotazione ({ currency, price, priceEur, previousClose, changePct, marketTime, kind:
 * 'close' }) oppure null con `why`: session (seduta mancante o aperta), festa (giorno dubbio), hist (storico mancante), early
 * (storico raccolto prima della chiusura o entro il margine), noday (nessun punto della seduta), gap (manca il giorno feriale
 * immediatamente precedente), price (valori non validi).
 */
export function explainClose(hist, session) {
  const no = (why) => ({ value: null, why });
  if (!session || !fin(session.closeAt) || !session.day || session.open) return no('session');
  if (session.doubt) return no('festa');
  const h = hist?.value && typeof hist.value === 'object' ? { at: hist.at, dTs: hist.value.dTs, dCl: hist.value.dCl } : hist;
  if (!h || !fin(h.at) || !Array.isArray(h.dTs) || !Array.isArray(h.dCl) || h.dTs.length !== h.dCl.length) return no('hist');
  // Misurato sulla cache del PC: gli storici raccolti prima della chiusura portano il prezzo del momento, non la chiusura; per
  // quelli raccolti nei primi 60 minuti dopo la chiusura non ci sono prove. Valgono solo quelli raccolti più tardi.
  if (h.at < session.closeAt + FRESH.histMarginMin * MIN) return no('early');
  const days = h.dTs.map((t) => lsPoint(t, 'hist'));
  let k = -1;
  for (let i = days.length - 1; i >= 0 && k < 0; i--) {
    if (!days[i]) continue;
    if (days[i].day === session.day) k = i;
    else if (days[i].day < session.day) break; // i punti successivi alla seduta (sabato, domenica) si saltano
  }
  // il punto della seduta è la chiusura: giorno concluso (00:00) oppure ultimo prezzo entro la chiusura
  if (k < 0 || days[k].at > session.closeAt + FRESH.closeSlackMin * MIN) return no('noday');
  // riferimento: SOLO il giorno feriale immediatamente precedente (i punti indicativi del fine settimana non contano)
  const want = prevSessionDay(session.day);
  if (sessionOfDay(want)?.doubt) return no('festa');
  let p = -1;
  for (let i = k - 1; i >= 0 && p < 0; i--) if (days[i] && !isWeekend(days[i].day)) p = i;
  if (p < 0 || days[p].day !== want) return no('gap');
  const price = h.dCl[k];
  const previousClose = h.dCl[p];
  if (!fin(price) || !(price > 0) || !fin(previousClose) || !(previousClose > 0)) return no('price');
  return { value: { currency: 'EUR', price, priceEur: price, previousClose, changePct: price / previousClose - 1, marketTime: Math.round(session.closeAt / 1000), kind: 'close' }, why: null };
}

/**
 * Chiusura dell'ultima seduta ricavata dallo storico giornaliero di LS: prezzo = valore del giorno della seduta, variazione
 * rispetto al giorno feriale immediatamente precedente, orario = chiusura della seduta (UTC vero), tipo 'close'. null se lo
 * storico è stato raccolto prima di 60 minuti dopo la chiusura, se manca il punto della seduta o il giorno precedente, o se
 * la seduta è aperta o cade in un giorno dubbio. Zero richieste: lavora su uno storico già scaricato.
 */
export const closeFromDaily = (hist, session) => explainClose(hist, session).value;

/** La stessa chiusura come voce da salvare ({ at: ora di raccolta dello storico, value }), oppure null. */
export function closeEntry(hist, session) {
  const value = closeFromDaily(hist, session);
  return value ? { at: hist.at, value } : null;
}
