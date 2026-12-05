// Regola unica «prezzi e variazioni di oggi = LS Exchange» (la borsa su cui esegue Trade Republic).
// Un numero mostrato come prezzo di oggi o variazione di oggi è una lettura del prezzo pubblico di LS Exchange (prezzo medio
// denaro/lettera) fatta dal PC, con l'ora scritta accanto. Qui c'è la regola, una sola per app, sentinella, raccoglitore e server:
// quando una lettura vale come numero pieno, quando va in grigio, quando è la chiusura della seduta e quando resta «in attesa».
// Funzioni pure: nessuna richiesta di rete, nessun file. Girano nel browser e in Node (lib/lsfresh.js le riesporta).
// Non decide MAI quante richieste partono verso LS Exchange né in che ordine: serve solo a giudicare letture già fatte.

const MIN = 60e3;
const HOUR = 3600e3;
const DAY = 864e5;

/** Limiti della regola, in minuti. */
export const FRESH = Object.freeze({
  liveMin: 30, // numero pieno: lettura del PC fatta da non più di 30 minuti
  greyMin: 180, // in grigio: lettura tra 30 minuti e 3 ore; oltre le 3 ore «in attesa»
  pointMin: 15, // numero pieno: alla lettura il punto di LS non aveva più di 15 minuti (altrimenti prezzo fermo: grigio)
  histMarginMin: 60, // chiusura ricavata dallo storico giornaliero: solo se lo storico è stato raccolto almeno 60 minuti dopo la chiusura
  clockSkewMin: 2, // una lettura «nel futuro» di oltre 2 minuti vuol dire orologio sbagliato: «in attesa»
  lateMin: 120, // una lettura fatta dopo la chiusura vale come chiusura solo entro 2 ore: poi LS sposta il riferimento del giorno (5/12/2026: 0,00% invece di +3,23%)
  closeSlackMin: 5, // l'ultimo punto della seduta può portare un orario di poco successivo alla chiusura (misurati fino a 23:01)
});
/** Seduta di LS Exchange: lunedì–venerdì, 07:30–23:00 ora di Berlino (minuti dalla mezzanotte). */
export const SESSION = Object.freeze({ zone: 'Europe/Berlin', openMin: 7 * 60 + 30, closeMin: 23 * 60 });
/**
 * Giorni feriali dubbi (mese-giorno): non c'è un calendario delle festività di LS e non si sa che cosa pubblichi in questi
 * giorni. Per una seduta che cade qui non si mostra nulla come valore di oggi: tutto «in attesa».
 */
export const DOUBT_DAYS = Object.freeze(['12-24', '12-25', '12-31', '01-01']);
/** Tipi di voce scritti dal raccoglitore: lettura della serie intraday, chiusura ricavata dallo storico, ultimo punto dello storico (nessun prezzo nella seduta). */
export const KINDS = Object.freeze(['intraday', 'close', 'hist']);

const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const validMs = (ms) => fin(ms) && Math.abs(ms) <= 8.64e15;
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const two = (n) => String(n).padStart(2, '0');

// --- Ora di Berlino (con ora legale), via Intl: uguale in Node e nel browser, qualunque sia il fuso del dispositivo
let fmt = null;
const offsets = new Map(); // scarto di Berlino per ora intera (il cambio dell'ora cade sempre su un'ora intera UTC)
function berlinOffset(ms) {
  const key = Math.floor(ms / HOUR);
  let off = offsets.get(key);
  if (off === undefined) {
    fmt ||= new Intl.DateTimeFormat('en-GB', { timeZone: SESSION.zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
    const p = {};
    for (const x of fmt.formatToParts(new Date(key * HOUR))) p[x.type] = x.value;
    off = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - key * HOUR;
    if (offsets.size > 4096) offsets.clear();
    offsets.set(key, off);
  }
  return off;
}
/** Ora di Berlino di un istante vero, scritta come se fosse UTC (la stessa convenzione dei punti intraday di LS). */
export const berlinWall = (ms) => ms + berlinOffset(ms);
/** Contrario di berlinWall: istante vero di un'ora di Berlino scritta come UTC. */
export function wallToUtc(wall) {
  const guess = wall - berlinOffset(wall);
  return wall - berlinOffset(guess);
}

const weekday = (wallMidnight) => {
  const wd = new Date(wallMidnight).getUTCDay();
  return wd >= 1 && wd <= 5;
};
const doubtful = (day) => DOUBT_DAYS.includes(String(day).slice(5));
const dayStartOf = (day) => (/^\d{4}-\d{2}-\d{2}$/.test(String(day)) ? Date.parse(`${day}T00:00:00Z`) : NaN);

/** Seduta di un giorno dato ('AAAA-MM-GG'): { day, openAt, closeAt, doubt } in istanti veri; null se non è un giorno feriale. */
export function sessionOfDay(day) {
  const d0 = dayStartOf(day);
  if (!validMs(d0) || !weekday(d0)) return null;
  return { day, openAt: wallToUtc(d0 + SESSION.openMin * MIN), closeAt: wallToUtc(d0 + SESSION.closeMin * MIN), doubt: doubtful(day) };
}
/** Giorno feriale immediatamente precedente ('AAAA-MM-GG'); null se la data non è valida. */
export function prevSessionDay(day) {
  let d0 = dayStartOf(day);
  if (!validMs(d0)) return null;
  do d0 -= DAY;
  while (!weekday(d0));
  return isoDay(d0);
}

let memo = null;
/**
 * L'UNICO orologio di seduta per validità ed etichette: seduta in corso o, a borsa chiusa, l'ultima.
 * { day: 'AAAA-MM-GG' di Berlino, openAt, closeAt (istanti veri), open, doubt }. `doubt`: la seduta cade in un giorno dubbio
 * (DOUBT_DAYS): chi mostra numeri deve trattarla come «in attesa», né aperta né chiusa.
 * Non è l'orologio che decide quante richieste partono verso LS (quello resta nel raccoglitore e non si tocca).
 */
export function lsSession(now = Date.now()) {
  if (!validMs(now)) return null;
  const key = Math.floor(now / MIN);
  if (memo?.key === key) return memo.s;
  const wall = berlinWall(now);
  let d0 = Math.floor(wall / DAY) * DAY; // mezzanotte di Berlino del giorno in corso
  if (!weekday(d0) || wall < d0 + SESSION.openMin * MIN) {
    do d0 -= DAY;
    while (!weekday(d0));
  }
  const day = isoDay(d0);
  const openAt = wallToUtc(d0 + SESSION.openMin * MIN);
  const closeAt = wallToUtc(d0 + SESSION.closeMin * MIN);
  const s = Object.freeze({ day, openAt, closeAt, open: now >= openAt && now < closeAt, doubt: doubtful(day) });
  memo = { key, s };
  return s;
}

/**
 * Tipo di una voce salvata. Le voci di prima, senza `kind`, valgono come lettura intraday: non si deduce MAI che siano una
 * chiusura (misurato: 3 letture vere con il punto alle 22:00:00 e variazione zero sarebbero passate per chiusure). Tipo
 * scritto ma sconosciuto: null.
 */
export function kindOf(entry) {
  const k = entry?.value?.kind;
  if (k === undefined || k === null || k === '') return 'intraday';
  return KINDS.includes(k) ? k : null;
}

/**
 * L'UNICO punto in cui l'orario di un prezzo di LS diventa un istante vero. Misurato sui dati salvati: la serie intraday di
 * LS scrive l'ora di Berlino come se fosse UTC (lettura delle 21:16:45Z con il punto alle «22:15:00Z», +1 h in inverno e +2 h
 * in estate); lo storico giornaliero e le chiusure ricavate dallo storico usano invece l'UTC vero.
 * `marketTime` in secondi, `kind` come in KINDS. → { at: istante vero in ms, day: giorno di Berlino 'AAAA-MM-GG' } oppure null.
 */
export function lsPoint(marketTime, kind) {
  const t = Number(marketTime) * 1000;
  if (!(t > 0) || !validMs(t)) return null;
  if (kind === 'intraday') return { at: wallToUtc(t), day: isoDay(t) };
  if (kind === 'close' || kind === 'hist') return { at: t, day: isoDay(berlinWall(t)) };
  return null;
}

/**
 * Stato di una lettura di LS Exchange adesso. `entry` = { at: ora della lettura sul PC (ms), value: { price, changePct,
 * marketTime, kind, flag } } come nei file del raccoglitore e nel feed.
 * Restituisce sempre un oggetto:
 *   state  'live'  numero pieno: letta da non più di 30 minuti, su un punto della seduta di oggi vecchio al massimo 15 minuti;
 *          'grey'  numero in grigio: letta tra 30 minuti e 3 ore fa, oppure prezzo fermo, oppure (a borsa chiusa) letta prima
 *                  della chiusura. NON entra in classifiche di oggi, sezioni live, segnali, avvisi, tendenza live;
 *          'close' a borsa chiusa: chiusura dell'ultima seduta (letta entro 2 ore dalla chiusura, o ricavata dallo storico
 *                  giornaliero raccolto almeno 60 minuti dopo);
 *          'wait'  «in attesa»: nessun numero di oggi.
 *   why    motivo: live | aged, stale, preclose (grigio) | read, daily (chiusura) | none, nols, kind, clock, festa, flag,
 *          nopoint, old, late, early (attesa)
 *   price, changePct  solo se lo stato non è 'wait' (changePct null se LS non l'ha dato)
 *   pointAt  istante vero del punto di LS; readAt  ora della lettura; day  giorno della seduta; kind, legacy (voce senza tipo)
 *   last   ultimo prezzo LS noto { price, at } per la casella in attesa, se esiste
 */
export function lsReading(entry, now = Date.now()) {
  const S = lsSession(now);
  const v = entry && typeof entry === 'object' && entry.value && typeof entry.value === 'object' ? entry.value : null;
  const price = v ? (v.price > 0 && fin(v.price) ? v.price : v.priceEur > 0 && fin(v.priceEur) ? v.priceEur : null) : null;
  const readAt = v && validMs(entry.at) ? entry.at : null;
  const kind = v ? kindOf(entry) : null;
  const pt = kind ? lsPoint(v.marketTime, kind) : null;
  const skew = FRESH.clockSkewMin * MIN;
  const known = price !== null && readAt !== null;
  const base = {
    state: 'wait', why: 'none', price: null, changePct: null,
    pointAt: pt ? pt.at : null, readAt, day: S ? S.day : null, kind, legacy: !!v && (v.kind === undefined || v.kind === null || v.kind === ''), now,
    last: known ? { price, at: pt && pt.at <= readAt + skew ? pt.at : readAt } : null,
  };
  const wait = (why) => ({ ...base, why });
  const show = (state, why) => ({ ...base, state, why, price, changePct: fin(v.changePct) ? v.changePct : null, last: null });
  if (!known) return base;
  if (!kind) return wait('kind');
  if (!S || readAt > now + skew) return wait('clock');
  if (S.doubt) return wait('festa');
  if (v.flag) return { ...wait('flag'), flag: String(v.flag) };
  if (kind === 'close') {
    // chiusura ricavata dallo storico giornaliero: vale a borsa chiusa, per l'ultima seduta, se lo storico è stato raccolto con il margine
    if (!pt || S.open || pt.at !== S.closeAt) return wait('old');
    if (readAt < S.closeAt + FRESH.histMarginMin * MIN) return wait('early');
    return show('close', 'daily');
  }
  if (readAt < S.openAt) return wait('old'); // letta in una seduta precedente, o prima dell'apertura
  if (kind === 'hist' || !pt) return wait('nopoint'); // LS non aveva prezzi della seduta: il valore è un vecchio punto dello storico
  if (pt.at > readAt + skew) return wait('clock'); // punto «dopo» la lettura: orologio del PC indietro
  // il punto deve essere della seduta: stesso giorno di Berlino, tra apertura e chiusura (mai un punto di ieri o del fine settimana)
  if (pt.day !== S.day || pt.at < S.openAt || pt.at > S.closeAt + FRESH.closeSlackMin * MIN) return wait('nopoint');
  if (S.open) {
    const age = now - readAt;
    if (age > FRESH.greyMin * MIN) return wait('old');
    if (age > FRESH.liveMin * MIN) return show('grey', 'aged');
    return readAt - pt.at > FRESH.pointMin * MIN ? show('grey', 'stale') : show('live', 'live');
  }
  if (readAt >= S.closeAt) return readAt <= S.closeAt + FRESH.lateMin * MIN ? show('close', 'read') : wait('late');
  // letta prima della chiusura: in grigio, con la sua ora, se alla chiusura non aveva più di 3 ore (come a borsa aperta)
  return S.closeAt - readAt <= FRESH.greyMin * MIN ? show('grey', 'preclose') : wait('old');
}
/** Strumento che il PC non legge su LS Exchange (nessun codice LS): sempre «non letto su LS». */
export const noLsReading = (now = Date.now()) => ({ state: 'wait', why: 'nols', price: null, changePct: null, pointAt: null, readAt: null, day: lsSession(now)?.day ?? null, kind: null, legacy: false, now, last: null });
/** La lettura vale come valore di oggi per classifiche, sezioni live, segnali, avvisi e variazione pubblicata? Solo numero pieno o chiusura. */
export const readingValid = (r) => r?.state === 'live' || r?.state === 'close';

// --- Etichette (ora italiana = ora di Berlino). Mai «NaN» o «undefined»: con dati non validi resta «in attesa».
const WD = ['dom', 'lun', 'mar', 'mer', 'gio', 'ven', 'sab'];
const WD_LONG = ['domenica', 'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato'];
const wallDate = (ms) => (validMs(ms) ? new Date(berlinWall(ms)) : null);
/** Ora italiana «14:32» di un istante vero. */
export function lsClock(ms) {
  const d = wallDate(ms);
  return d ? `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}` : '–';
}
/** Giorno italiano «ven 04/12» di un istante vero. */
export function lsDayLabel(ms) {
  const d = wallDate(ms);
  return d ? `${WD[d.getUTCDay()]} ${two(d.getUTCDate())}/${two(d.getUTCMonth() + 1)}` : '–';
}
const dateOf = (ms) => {
  const d = wallDate(ms);
  return d ? `${two(d.getUTCDate())}/${two(d.getUTCMonth() + 1)}` : '–';
};
/** «ven 04/12» da un giorno di seduta 'AAAA-MM-GG'; `long`: «venerdì 04/12». */
export function sessionDayLabel(day, long = false) {
  const d0 = dayStartOf(day);
  if (!validMs(d0)) return '–';
  const d = new Date(d0);
  return `${(long ? WD_LONG : WD)[d.getUTCDay()]} ${two(d.getUTCDate())}/${two(d.getUTCMonth() + 1)}`;
}
/** Prezzo in euro per le etichette: «55,40 €», «4,873 €», «1.234,50 €». */
export function lsMoney(x) {
  if (!fin(x)) return '–';
  const a = Math.abs(x);
  let dec = 2;
  if (a > 0 && a < 10) dec = a >= 0.1 ? 3 : Math.min(8, 2 - Math.floor(Math.log10(a)));
  let [int, frac = ''] = a.toFixed(dec).split('.');
  while (frac.length > 2 && frac.endsWith('0')) frac = frac.slice(0, -1);
  int = int.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${x < 0 ? '−' : ''}${int},${frac} €`;
}
/**
 * Etichetta della casella, parole sempre uguali: «LS 14:32» (ora del punto di LS), «letto prima della chiusura alle 21:40»
 * (ora della lettura), «chiusura LS ven 04/12», «in attesa», «non letto su LS».
 */
export function readingLabel(r) {
  if (r?.state === 'close' && validMs(dayStartOf(r.day))) return `chiusura LS ${sessionDayLabel(r.day)}`;
  if (r?.state === 'grey' && r.why === 'preclose' && validMs(r.readAt)) return `letto prima della chiusura alle ${lsClock(r.readAt)}`;
  if ((r?.state === 'live' || r?.state === 'grey') && validMs(r.pointAt)) return `LS ${lsClock(r.pointAt)}`;
  return r?.why === 'nols' ? 'non letto su LS' : 'in attesa';
}
const WAIT_WHY = {
  none: 'nessuna lettura', kind: 'dato non riconosciuto', clock: 'orologio', festa: 'festività', flag: 'controllo LS',
  nopoint: 'nessun prezzo LS della seduta', old: 'lettura vecchia', late: 'letto dopo la chiusura', early: 'chiusura in arrivo', nols: '',
};
/** Motivo breve dell'attesa («orologio», «lettura vecchia»…); stringa vuota se la lettura non è in attesa. */
export const waitReason = (r) => (r?.state === 'wait' ? WAIT_WHY[r.why] ?? '' : '');
/** Ultimo prezzo LS noto per la casella in attesa, in piccolo: «LS 55,40 € · ven 22:32» (oltre 6 giorni: «23/11 07:53»); '' se manca. */
export function lastLabel(r) {
  const l = r?.last;
  if (!l || !(l.price > 0) || !fin(l.price) || !validMs(l.at)) return '';
  const recent = validMs(r.now) && r.now - l.at < 6 * DAY && l.at - r.now < DAY;
  return `LS ${lsMoney(l.price)} · ${recent ? WD[wallDate(l.at).getUTCDay()] : dateOf(l.at)} ${lsClock(l.at)}`;
}
/** Frase per notifiche e schede: «Prezzo LS letto il 07/12 alle 14:32», «Chiusura LS di venerdì 04/12». */
export function readingText(r) {
  if (r?.state === 'close' && validMs(dayStartOf(r.day))) return `Chiusura LS di ${sessionDayLabel(r.day, true)}`;
  if ((r?.state === 'live' || r?.state === 'grey') && validMs(r.readAt)) return `Prezzo LS letto ${r.why === 'preclose' ? 'prima della chiusura, ' : ''}il ${dateOf(r.readAt)} alle ${lsClock(r.readAt)}`;
  return r?.why === 'nols' ? 'Non letto su LS Exchange' : 'In attesa di una lettura su LS Exchange';
}
