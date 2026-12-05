// Netto più probabile e perdite attese COMPRANDO ADESSO (regole dell'utente, 5/12/2026): si calcolano sul prezzo di acquisto, cioè
// il prezzo di LS Exchange (la borsa di Trade Republic) verificato dal PC, sul rialzo atteso dalla previsione e sulla volatilità,
// e si ricalcolano a ogni nuova lettura del prezzo. La previsione nasce su un prezzo (`base`) e porta a un prezzo più probabile
// in euro a fine periodo. Se il prezzo di acquisto è PIÙ ALTO del prezzo della previsione, quella parte del rialzo atteso è già
// avvenuta e non resta da guadagnare. Se è PIÙ BASSO il guadagno NON aumenta (decisione del 5/12/2026): la previsione è un tasso,
// dal prezzo più basso vale lo stesso rialzo atteso, e la distanza tra i due prezzi può venire da un'altra fonte, da una lettura
// più vecchia o da un quadro fermo: non è uno sconto. Funzioni pure.
import { normCdf, Z_P10 } from './projection.js';
import { pct, eur } from './format.js';
import { sessionStart, nextSession, stampOf } from './signals.js';

const fin = (x) => typeof x === 'number' && Number.isFinite(x);

/** Oltre questi limiti tra prezzo di acquisto e prezzo della previsione i due prezzi non sono confrontabili (altra quotazione, frazionamento, dato sbagliato): nessun calcolo. */
export const BUY_RATIO = [0.7, 1.5];

/**
 * Di quanto si abbassa il logaritmo del rialzo atteso comprando a `ratio` volte il prezzo della previsione: tutto il rialzo già
 * avvenuto se il prezzo di acquisto è più alto (ratio > 1), ZERO se è più basso (mai un guadagno in più).
 */
const buyShift = (ratio) => Math.max(0, Math.log(ratio));

/** Netto (frazione del capitale) con un rendimento lordo `g`: imposta solo sul guadagno, costi degli ordini, mai sotto −100%. */
const netOf = (g, tax, costs) => Math.max(-1, g - (g > 0 ? g * tax : 0) - costs);

/**
 * Perdite attese, in frazione del capitale: media delle perdite nette su tutti i casi (quelli in guadagno contano zero), cioè
 * probabilità di perdere × quanto si perde. È la stessa grandezza delle «perdite attese» del «Guadagno netto reale».
 * Il rendimento lordo del periodo è lognormale: ln(1 + rendimento) ha media `lnMean` e scarto `sigma`. Formula chiusa.
 */
export function expectedLoss(lnMean, sigma, tax = 0.26, costs = 0) {
  if (!fin(lnMean) || !fin(sigma) || sigma < 0) return null;
  const c = fin(costs) && costs > 0 ? costs : 0;
  const t = fin(tax) ? Math.min(Math.max(tax, 0), 0.99) : 0.26;
  if (!(sigma > 0)) return Math.max(0, -netOf(Math.exp(lnMean) - 1, t, c)); // senza volatilità c'è un solo esito
  const F = (k) => normCdf((k - lnMean) / sigma); // probabilità che ln(1 + rendimento) sia sotto k
  const M = (k) => Math.exp(lnMean + (sigma * sigma) / 2) * normCdf((k - lnMean - sigma * sigma) / sigma); // media di (1 + rendimento) in quei casi
  let loss = (1 + c) * F(0) - M(0); // prezzo finale sotto il prezzo di acquisto: si perde la discesa più i costi
  if (c > 0) {
    const k = Math.log(1 + c / (1 - t)); // guadagno lordo che, tolta l'imposta, non copre ancora i costi
    loss += (c + 1 - t) * (F(k) - F(0)) - (1 - t) * (M(k) - M(0));
    const z = Math.log(c); // non si perde più del capitale investito
    loss -= c * F(z) - M(z);
  }
  return Math.max(0, loss);
}

/**
 * Previsione di un periodo vista dal prezzo di acquisto.
 * @param dist  distribuzione del periodo secondo la previsione, riferita al prezzo `base`:
 *              { lnMean: media del logaritmo di (1 + rendimento lordo), sigma: volatilità del periodo (σ annua × √anni),
 *                tax: aliquota sulla plusvalenza, costs: costi degli ordini in frazione del capitale }
 * @param base  prezzo su cui è stata calcolata la previsione
 * @param buy   prezzo di acquisto (LS Exchange, verificato)
 * @returns null se manca un dato o i prezzi non sono confrontabili; altrimenti, in frazione del capitale investito:
 *   moved    quanto il prezzo di acquisto dista dal prezzo della previsione (0,03 = già salito del 3%: rialzo già avvenuto;
 *            negativo = prezzo di acquisto più basso: la distanza è dichiarata ma NON è contata come guadagno)
 *   gross    rialzo lordo più probabile dal prezzo di acquisto a fine periodo (mediano: la volatilità lo abbassa)
 *   median   netto più probabile, dopo imposta e costi (metà dei casi meglio, metà peggio)
 *   expLoss  perdite attese (probabilità di perdere × quanto si perde)
 *   real     netto più probabile tolte le perdite attese (median − expLoss)
 *   p        probabilità di chiudere in guadagno dopo imposta e costi: quota dei casi in cui il netto di questa cella è positivo
 *   p10      netto nel caso sfavorevole: in 1 caso su 10 va peggio di così
 *   low, high  netto con il prezzo una volatilità sotto e una sopra il più probabile (circa 2 casi su 3 stanno in mezzo)
 */
export function buyNet(dist, base, buy, spread = 0) {
  const d = buyDist(dist, base, buy, spread);
  if (!d) return null;
  const { lnMean: a, sigma, tax, costs } = d;
  const net = (z) => netOf(Math.exp(a + z * sigma) - 1, tax, costs);
  const median = net(0);
  const expLoss = expectedLoss(a, sigma, tax, costs);
  // `gross` è il rialzo del prezzo dal prezzo di acquisto (dividendi compresi), prima dello spread: lo spread è un costo, non un calo del prezzo
  return { moved: buy / base - 1, spread: d.spread, gross: Math.exp(a - Math.log(1 - d.spread)) - 1, median, expLoss, real: median - expLoss, p: normCdf((a - Math.log(1 + costs / (1 - Math.min(Math.max(tax, 0), 0.99)))) / sigma), p10: net(Z_P10), low: net(-1), high: net(1) };
}

/** Spread del giro completo (comprare e rivendere) in frazione del prezzo: mai negativo, al massimo il 50%. */
const spreadOf = (spread) => (fin(spread) && spread > 0 ? Math.min(spread, 0.5) : 0);

/**
 * La distribuzione del periodo vista dal prezzo di acquisto (stessi limiti e stesso spostamento di buyNet, che parte da qui): per
 * gli indicatori che devono dare gli stessi numeri della cella «comprando adesso» (probabilità di perdita, guadagno tipico,
 * guadagno corretto per il rischio, asimmetria, scheda dello strumento). Prezzo di acquisto più alto del prezzo della previsione:
 * stesso prezzo più probabile in euro, visto dal prezzo di acquisto. Più basso: la previsione così com'è, mai più favorevole.
 * Oggetto nuovo: non eredita valori già calcolati sulla distribuzione della previsione.
 * @param spread  spread impostato dall'utente, in frazione (0,002 = 0,2%). Il prezzo di LS Exchange è la media tra il prezzo a cui
 *                si compra e quello a cui si vende: comprare e rivendere costa lo spread, tolto una volta dal capitale investito
 *                come negli scenari simulati (netReturn in montecarlo.js). Il valore predefinito 0 non cambia nulla.
 * @returns null se manca un dato o i prezzi non sono confrontabili; altrimenti { lnMean, sigma, tax, costs, vol, spread }
 */
export function buyDist(dist, base, buy, spread = 0) {
  if (!dist || !fin(dist.lnMean) || !(dist.sigma > 0) || !(base > 0) || !(buy > 0)) return null;
  const ratio = buy / base;
  if (!(ratio > BUY_RATIO[0] && ratio < BUY_RATIO[1])) return null;
  const s = spreadOf(spread);
  return { lnMean: dist.lnMean - buyShift(ratio) + Math.log(1 - s), sigma: dist.sigma, tax: fin(dist.tax) ? dist.tax : 0.26, costs: fin(dist.costs) && dist.costs > 0 ? dist.costs : 0, vol: dist.vol, spread: s };
}

/**
 * Frase sui costi per i testi delle sezioni live: che cosa è tolto dal netto e che cosa no. Il prezzo di LS Exchange è una media
 * tra prezzo di acquisto e prezzo di vendita; lo spread è tolto solo se l'utente lo ha impostato; l'imposta di bollo non è tolta.
 * @param spread  spread usato nel calcolo (frazione)
 * @param short   versione breve, per la nota della sezione
 */
export function costNote(spread = 0, short = false) {
  const s = spreadOf(spread);
  if (short) {
    return s > 0
      ? `dopo l’imposta sulla plusvalenza, le commissioni dei due ordini e lo spread impostato (${pct(s, false, 2)}); l’imposta di bollo non è tolta`
      : 'dopo l’imposta sulla plusvalenza e le commissioni dei due ordini; il prezzo di LS Exchange è la media tra il prezzo a cui si compra e quello a cui si vende: spread e imposta di bollo non sono tolti (lo spread si imposta in «Spread stimato azioni/ETF»)';
  }
  const mid = 'il prezzo di LS Exchange è la media tra il prezzo a cui si compra e quello a cui si vende';
  return s > 0
    ? `dopo l’imposta sulla plusvalenza, le commissioni dei due ordini e lo spread impostato (${pct(s, false, 2)}, «Spread stimato azioni/ETF» nelle impostazioni); ${mid}; l’imposta di bollo dello 0,20% l’anno non è tolta`
    : `dopo l’imposta sulla plusvalenza e le commissioni dei due ordini; ${mid}: la differenza tra i due (spread) non è tolta, perché nelle impostazioni «Spread stimato azioni/ETF» è 0%, e non è tolta l’imposta di bollo dello 0,20% l’anno`;
}

/**
 * Sezioni live, ordine per una colonna «Più probabile»: vale il valore MOSTRATO nella cella (comprando adesso, dal prezzo di
 * acquisto), non la classifica generale calcolata sul prezzo della previsione. Valori mancanti sempre in fondo, in ogni direzione;
 * a parità di valore, per nome.
 * @param valueOf  valore mostrato di una riga
 * @param dir      negativo = dal più alto, positivo = dal più basso
 */
export function shownCompare(valueOf, dir = -1, nameOf = (r) => r.name ?? '') {
  return (a, b) => {
    const va = valueOf(a);
    const vb = valueOf(b);
    const na = !fin(va);
    const nb = !fin(vb);
    if (na !== nb) return na ? 1 : -1;
    if (na || va === vb) return String(nameOf(a)).localeCompare(String(nameOf(b)));
    return (va < vb ? -1 : 1) * (dir < 0 ? -1 : 1);
  };
}
/** Posizione (1 = valore mostrato più alto) delle righe che hanno un valore mostrato; le altre restano senza posizione. */
export function shownRanks(rows, valueOf, idOf, nameOf) {
  const ranked = rows.filter((r) => fin(valueOf(r))).sort(shownCompare(valueOf, -1, nameOf));
  return new Map(ranked.map((r, k) => [idOf(r), k + 1]));
}

/**
 * Prezzi di una riga «comprando adesso»: tutti riferiti al prezzo di acquisto, mai al prezzo su cui è calcolata la previsione
 * (a quel prezzo non si può più comprare).
 * @param base    prezzo su cui è calcolata la previsione
 * @param buy     prezzo di acquisto (LS Exchange)
 * @param pxF     moltiplicatore del SOLO prezzo nel periodo secondo la previsione: senza i dividendi distribuiti, che escono dal prezzo
 * @param grossF  moltiplicatore lordo del periodo, dividendi compresi (se manca: uguale a pxF, nessun dividendo)
 * @returns null se manca un dato o i prezzi non sono confrontabili; altrimenti
 *   now     prezzo di adesso = prezzo di acquisto
 *   target  prezzo più probabile a fine periodo. Prezzo di acquisto più alto del prezzo della previsione: stesso prezzo finale in
 *           euro (base × pxF). Più basso: stesso rialzo dal prezzo di acquisto (buy × pxF), mai un guadagno in più
 *   diff    target ÷ buy − 1: variazione del solo prezzo dal prezzo di acquisto
 *   divs    parte del rialzo lordo che arriva come dividendi distribuiti nel periodo, in frazione del prezzo di acquisto
 *   gross   diff + divs: rialzo lordo dal prezzo di acquisto, lo stesso «gross» di buyNet
 */
export function buyPrices(base, buy, pxF, grossF = null) {
  if (!fin(pxF) || !(pxF > 0) || !(base > 0) || !(buy > 0)) return null;
  const ratio = buy / base;
  if (!(ratio > BUY_RATIO[0] && ratio < BUY_RATIO[1])) return null;
  const from = Math.min(base, buy); // stessa regola di buyShift: il prezzo più basso non aggiunge rialzo
  const target = from * pxF;
  const diff = target / buy - 1;
  const gross = fin(grossF) && grossF > 0 ? (from * grossF) / buy - 1 : diff;
  const divs = gross - diff;
  return { now: buy, target, diff, divs: divs > 1e-9 ? divs : 0, gross };
}

/**
 * Frase del prezzo più probabile per il testo della cella «comprando adesso»: la percentuale accanto al prezzo è la variazione
 * del solo prezzo dal prezzo di acquisto; per chi distribuisce dividendi la parte dei dividendi è scritta a parte.
 * @param px  risultato di buyPrices
 */
export function priceNote(px) {
  if (!px || !fin(px.target) || !fin(px.diff)) return '';
  const head = `prezzo più probabile ${eur(px.target)}: ${pct(px.diff, true, 1)} dal prezzo di acquisto`;
  return px.divs >= 0.0005
    ? `${head}, senza i dividendi distribuiti nel periodo (${pct(px.divs, true, 1)}); con i dividendi ${pct(px.gross, true, 1)}, prima di imposta e costi`
    : `${head}, prima di imposta e costi`;
}

/** Durata della seduta di LS Exchange secondo il calendario dell'app: dalle 06:00 alle 22:00 UTC, dal lunedì al venerdì (come sessionStart e i dati live). */
export const SESSION_MS = 16 * 3600e3;
const dayIt = (ms) => new Date(ms).toLocaleDateString('it-IT', { weekday: 'long', day: '2-digit', month: '2-digit', timeZone: 'Europe/Rome' });
const clockIt = (ms) => new Date(ms).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Rome' });
/**
 * Borsa chiusa adesso? null a borsa aperta; altrimenti, già scritti in italiano e con l'ora italiana:
 *   session  il giorno dell'ultima seduta, quella del prezzo di chiusura («venerdì 04/12»)
 *   reopens  giorno e ora della riapertura («lunedì 07/12 alle 07:00»)
 */
export function marketClosed(now = Date.now()) {
  const start = sessionStart(now);
  if (now - start < SESSION_MS) return null;
  const next = nextSession(now);
  return { session: dayIt(start), reopens: `${dayIt(next)} alle ${clockIt(next)}` };
}
/**
 * Da quale prezzo è calcolato un numero delle sezioni live, per il testo della cella. «Comprando adesso» solo a borsa aperta;
 * a borsa chiusa si dice che la borsa è chiusa, che il prezzo è la chiusura di quale seduta e da quando si può comprare.
 * @param priceText  prezzo già scritto («104,60 €»)
 * @param checked    quando il PC ha letto il prezzo (millisecondi), se noto
 */
export function buyWhen(priceText, checked, now = Date.now()) {
  const shut = marketClosed(now);
  if (!shut) return `comprando adesso a ${priceText} (LS Exchange${checked ? `, verificato ${stampOf(checked)}` : ''})`;
  return `borsa chiusa: calcolato sul prezzo di chiusura della seduta di ${shut.session}, ${priceText} (LS Exchange${checked ? `, letto dal PC ${stampOf(checked)}` : ''}); si può comprare solo dalla riapertura di ${shut.reopens}, a un prezzo che può essere diverso`;
}
/**
 * Parole delle sezioni live secondo lo stato della borsa, per intestazioni, celle e nota della sezione:
 *   shut  come marketClosed
 *   buy   dopo «netto più probabile …», «calcolati …»: «comprando adesso» oppure «sul prezzo di chiusura della seduta di …»
 *   head  lo stesso, per l'intestazione delle colonne, con l'avviso di borsa chiusa
 *   day   dopo «rialzo …»: «di oggi» oppure «della seduta di …»
 *   warn  avviso da mettere in evidenza a borsa chiusa (vuoto a borsa aperta)
 */
export function liveWords(now = Date.now()) {
  const shut = marketClosed(now);
  const day = shut ? `della seduta di ${shut.session}` : 'di oggi';
  // Che cosa fa il calcolo con il rialzo della seduta: NON lo toglie. Si toglie solo la distanza tra prezzo di acquisto e prezzo
  // della previsione (buyShift). Nemmeno il rialzo verso il prezzo obiettivo degli analisti è riportato al prezzo di adesso.
  const rule = `Il rialzo ${day} NON è tolto dal guadagno: la previsione è calcolata sull’ultimo prezzo dei dati, di norma di pochi minuti prima, e quando la tendenza recente entra nel calcolo il rialzo ${day} ne fa parte e alza il valore. Si toglie solo la differenza tra il prezzo di acquisto e il prezzo su cui è calcolata la previsione, quando il prezzo di acquisto è più alto (lo dice il testo della cella); se è più basso non si aggiunge nulla. Il rialzo verso il prezzo obiettivo degli analisti può essere misurato da un prezzo di alcune ore prima: neanche lì il rialzo ${day} è tolto.`;
  const ruleShort = `il rialzo ${day} non viene tolto: la previsione è calcolata sull’ultimo prezzo dei dati e, se la tendenza recente entra nel calcolo, lo comprende; si toglie solo la differenza tra il prezzo di acquisto e il prezzo su cui è calcolata la previsione, quando il prezzo di acquisto è più alto`;
  if (!shut) return { shut: null, buy: 'comprando adesso', head: 'COMPRANDO ADESSO al prezzo di LS Exchange verificato dal PC', day, warn: '', rule, ruleShort };
  return {
    shut,
    buy: `sul prezzo di chiusura della seduta di ${shut.session}`,
    head: `SUL PREZZO DI CHIUSURA di LS Exchange della seduta di ${shut.session} (BORSA CHIUSA: si può comprare solo dalla riapertura di ${shut.reopens}, a un prezzo che può essere diverso)`,
    day,
    warn: `Borsa chiusa: prezzi, rialzi e importi di questa sezione sono quelli della chiusura della seduta di ${shut.session}; si può comprare solo dalla riapertura di ${shut.reopens}, a un prezzo che può essere diverso, e gli importi cambiano con quel prezzo`,
    rule,
    ruleShort,
  };
}

/**
 * Frase sul rialzo con cui è calcolato il numero di una cella «Più probabile»: il rialzo del periodo davvero usato dal calcolo,
 * non la sola previsione annua di partenza, e da dove viene la differenza (tendenza recente fino a 90 giorni, rendimento di
 * lungo periodo oltre il primo anno, media con gli ultimi aggiornamenti).
 * @param days       giorni del periodo
 * @param periodMove rialzo atteso del periodo usato dal calcolo (frazione; già tolti i costi annui del fondo)
 * @param rate       previsione annua di partenza (frazione, prima dei costi annui del fondo)
 * @param ter        costi annui del fondo (frazione)
 * @param trend      stato della tendenza recente sotto 1 anno (trendState in projection.js); «confermata / non confermata dalla
 *                   previsione» si scrive solo per 'confirmed' e 'rejected', cioè quando ha deciso la regola automatica
 * @param trendRho   peso della tendenza impostato a mano (solo con trend 'manual')
 * @param capped     la tendenza è stata limitata al rendimento annuo previsto
 * @param rateLong   rendimento atteso di lungo periodo usato dopo la validità della previsione (da 1 anno in su)
 * @param rateYears  per quanti anni vale la previsione di partenza (di norma 1: il prezzo obiettivo degli analisti è a 12 mesi)
 */
export function riseNote({ days, periodMove, rate, ter = 0, trend = null, trendRho = null, capped = false, rateLong = null, rateYears = 1 } = {}) {
  const p = (x) => pct(x, true, 1);
  if (!fin(periodMove) || !(days > 0)) return fin(rate) ? `previsione ${p(rate)}/anno` : '';
  const y = days / 365;
  const head = `${periodMove < 0 ? 'calo' : 'rialzo'} atteso usato nel calcolo: ${p(periodMove)} nel periodo`;
  if (!fin(rate)) return head;
  const fee = fin(ter) && ter > 0.00005 ? ter : 0;
  const src = `previsione ${p(rate)}/anno${fee ? `, meno i costi annui del fondo ${pct(fee, false, 2)}` : ''}`;
  const only = (1 + rate - fee) ** y - 1; // quanto darebbe nel periodo la sola previsione di partenza
  const same = Math.abs(periodMove - only) < 0.0005;
  const alone = `la sola previsione (${src.replace('previsione ', '')}) darebbe ${p(only)}`;
  const smooth = same ? `${head} (${src})` : `${head}; ${alone}: la differenza viene dalla media con gli ultimi aggiornamenti`;
  if (y >= 1 - 1e-9) {
    const first = Math.min(y, fin(rateYears) && rateYears > 0 ? rateYears : 1);
    if (first >= y - 1e-9) return smooth; // la previsione di partenza vale per tutto il periodo
    const until = Math.abs(first - 1) < 1e-9 ? 'per il primo anno' : first < 1 ? `per i primi ${Math.max(1, Math.round(first * 12))} mesi` : `per i primi ${String(Math.round(first * 10) / 10).replace('.', ',')} anni`;
    return `${head}, in media ${p((1 + periodMove) ** (1 / y) - 1)}/anno: la previsione di ${p(rate)}/anno vale ${until}, poi il rendimento atteso di lungo periodo${fin(rateLong) ? ` (${p(rateLong)}/anno)` : ''}${fee ? `; tolti i costi annui del fondo (${pct(fee, false, 2)})` : ''}`;
  }
  if (trend === 'confirmed') {
    const how = capped ? ', fatta proseguire non oltre il rendimento annuo previsto' : '';
    const why = '(confermata dalla previsione: va nella stessa direzione)';
    return same ? `${head} (${src}), con la tendenza recente ${why}${how}` : `${head}; ${alone}, ${periodMove > only ? 'il resto viene' : 'la differenza viene'} dalla tendenza recente ${why}${how}`;
  }
  if (trend === 'manual') {
    const w = `peso della tendenza recente impostato a mano nel Portafoglio (${fin(trendRho) ? pct(trendRho, false, 0) : 'n.d.'}): non è confrontata con la previsione`;
    return same ? `${head} (${src}); ${w}` : `${head}; ${alone}, la differenza viene dal ${w}`;
  }
  const why = { rejected: 'non confermata dalla previsione: va nella direzione opposta', view: 'c’è una previsione verificata a breve: la tendenza non si aggiunge', nodata: 'dato della tendenza non disponibile', noforecast: 'manca una previsione propria dello strumento con cui confermarla' }[trend];
  if (!why) return smooth;
  return same ? `${smooth}, senza la tendenza recente (${why})` : `${smooth}; senza la tendenza recente (${why})`;
}

const pct1 = (x) => pct(x, false, 1);
/**
 * Frase sulla distanza tra prezzo di acquisto e prezzo della previsione, per il testo delle celle «comprando adesso».
 * Prezzo di acquisto più alto: quella parte del rialzo è già avvenuta ed è tolta dal guadagno. Più basso: la differenza è
 * dichiarata e si dice che NON è contata come guadagno. Vuota se i due prezzi coincidono (meno dello 0,05%).
 * @param moved     distanza (buyNet/buyReal): prezzo di acquisto ÷ prezzo della previsione − 1
 * @param baseText  prezzo della previsione già scritto (es. «101,88 €»)
 * @param pct       come scrivere una percentuale senza segno
 */
export function gapNote(moved, baseText, pct = pct1) {
  if (!fin(moved) || Math.abs(moved) < 0.0005) return '';
  return moved > 0
    ? `la previsione è calcolata a ${baseText}: il prezzo di acquisto è più alto (${pct(moved)} in più), questa parte del rialzo è già avvenuta ed è tolta dal guadagno`
    : `la previsione è calcolata a ${baseText}: il prezzo di acquisto è più basso (${pct(-moved)} in meno), ma questa differenza non è contata come guadagno; il rialzo atteso parte dal prezzo di acquisto`;
}

/**
 * «Guadagno netto reale» degli scenari simulati (scenario centrale − perdite attese) visto dal prezzo di acquisto.
 * Degli scenari sono pubblicati tre numeri riferiti al prezzo `base`: netto dello scenario centrale (`median`), perdite attese
 * (`expLoss`) e probabilità di perdita (`probLoss`). Lo scenario centrale si sposta sul prezzo di acquisto in modo esatto (stesso
 * prezzo finale in euro). Perdite attese e probabilità di perdita cambiano come cambiano, con lo stesso spostamento, quelle di
 * una distribuzione lognormale con la volatilità dello strumento (`sigma` = σ annua × √anni): le perdite attese in proporzione,
 * la probabilità per differenza. Comprando al prezzo della previsione i tre numeri restano quelli pubblicati. Comprando a un prezzo
 * PIÙ BASSO restano anch'essi quelli pubblicati, mai migliorati (stessa regola di buyNet): `moved` dichiara la distanza.
 * @returns null se manca un dato o i prezzi non sono confrontabili; altrimenti { moved, median, expLoss, probLoss, value }
 */
export function buyReal({ median, expLoss, probLoss = null, sigma = null, tax = 0.26, costs = 0 }, base, buy) {
  if (!fin(median) || !fin(expLoss) || !(base > 0) || !(buy > 0)) return null;
  const ratio = buy / base;
  if (!(ratio > BUY_RATIO[0] && ratio < BUY_RATIO[1])) return null;
  const moved = Math.abs(ratio - 1) < 1e-9 ? 0 : ratio - 1;
  // stesso prezzo o prezzo di acquisto più basso: i numeri pubblicati (nessun guadagno in più, nessuna perdita in meno)
  if (!(moved > 0)) return { moved, median, expLoss, probLoss: fin(probLoss) ? probLoss : null, value: median - expLoss };
  const t = fin(tax) ? Math.min(Math.max(tax, 0), 0.99) : 0.26;
  const c = fin(costs) && costs > 0 ? costs : 0;
  const g = median + c > 0 ? (median + c) / (1 - t) : median + c; // rendimento lordo dello scenario centrale
  if (!(1 + g > 0) || !(sigma > 0)) return null; // capitale azzerato nello scenario centrale, o volatilità sconosciuta
  const a0 = Math.log(1 + g);
  const a1 = a0 - buyShift(ratio);
  const l0 = expectedLoss(a0, sigma, t, c);
  const l1 = expectedLoss(a1, sigma, t, c);
  const loss = l0 > 1e-9 ? expLoss * (l1 / l0) : Math.max(0, expLoss + l1 - l0);
  const k = Math.log(1 + c / (1 - t)); // sotto questo guadagno lordo si chiude in perdita
  const prob = fin(probLoss) ? Math.min(1, Math.max(0, probLoss + normCdf((k - a1) / sigma) - normCdf((k - a0) / sigma))) : null;
  const m = netOf(Math.exp(a1) - 1, t, c);
  return { moved, median: m, expLoss: Math.min(1, loss), probLoss: prob, value: m - Math.min(1, loss) };
}
