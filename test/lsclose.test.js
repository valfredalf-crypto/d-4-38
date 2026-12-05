// Chiusura della seduta ricavata dallo storico giornaliero di LS Exchange già scaricato dal PC (nessuna richiesta in più).
// Storici reali della memoria del PC (ultimi punti), seduta di venerdì 4/12/2026.
import test from 'node:test';
import assert from 'node:assert/strict';
import { closeFromDaily, closeEntry, explainClose, lsSession, lsReading, readingLabel, FRESH } from '../lib/lsfresh.js';

const MIN = 60e3;
const at = (s) => Date.parse(s);
const iso = (ms) => new Date(ms).toISOString();
const sec = (s) => at(s) / 1000;
const hist = (atMs, points) => ({ at: atMs, value: { isin: null, wTs: [], wCl: [], dTs: points.map((p) => p[0]), dCl: points.map((p) => p[1]) } });
const SAT = at('2026-12-05T13:00:00Z');
const S = lsSession(SAT); // seduta di venerdì 4/12, chiusa alle 22:00Z
const CLOSE = at('2026-12-04T22:00:00Z');
const REAL = {
  // Boeing: raccolto venerdì alle 23:22:57Z (82 minuti dopo la chiusura); il punto di venerdì porta l'ora UTC vera dell'ultimo prezzo
  boeing: hist(1796426577716, [[1795910400, 152.97], [1795996800, 156], [1796083200, 159.88], [1796169600, 159.54], [1796256000, 160.4], [1796421601, 155.67]]),
  // Booking: raccolto sabato alle 11:02:55Z; venerdì è un giorno concluso (00:00:00Z) e dopo c'è già il punto indicativo del sabato
  booking: hist(1796468575909, [[1795996800, 137.95], [1796083200, 138.875], [1796169600, 140.45], [1796256000, 136.55], [1796342400, 138.9], [1796468421, 138.4]]),
  // Rolls-Royce: raccolto sabato alle 04:02:17Z
  rolls: hist(1796443337225, [[1795910400, 15.866], [1795996800, 15.926], [1796083200, 16.075], [1796169600, 16.57], [1796256000, 17.163], [1796421648, 16.699]]),
  // Leonardo: raccolto venerdì alle 16:04:04Z, a borsa aperta: il punto di venerdì è il prezzo di quel momento, non la chiusura
  leonardo: hist(1796400244410, [[1795910400, 52.005], [1795996800, 52.26], [1796083200, 52.74], [1796169600, 53.525], [1796256000, 55.745], [1796400231, 55.715]]),
  // BNP Paribas Easy Growth Europe: lo storico di LS si ferma a domenica 29/11
  stopped: hist(1796402001764, [[1795219200, 11.514], [1795305600, 11.536], [1795392000, 11.895], [1795478400, 11.909], [1795824000, 12.101], [1795975220, 12.122]]),
};

test('chiusura dallo storico: casi reali (Boeing −2,95%, Booking +1,72%, Rolls-Royce −2,70%)', () => {
  const b = closeFromDaily(REAL.boeing, S);
  assert.deepEqual({ ...b, changePct: +b.changePct.toFixed(6) }, { currency: 'EUR', price: 155.67, priceEur: 155.67, previousClose: 160.4, changePct: -0.029489, marketTime: sec('2026-12-04T22:00:00Z'), kind: 'close' });
  // la lettura del PC delle 21:47Z dava 156,44 e −2,47%: la chiusura vera è 155,67 e −2,95%
  const k = closeFromDaily(REAL.booking, S); // il punto del sabato dopo quello di venerdì non conta
  assert.deepEqual([k.price, k.previousClose, +k.changePct.toFixed(4), iso(k.marketTime * 1000), k.kind], [138.9, 136.55, 0.0172, '2026-12-04T22:00:00.000Z', 'close']);
  const r = closeFromDaily(REAL.rolls, S);
  assert.deepEqual([r.price, r.previousClose, +r.changePct.toFixed(4)], [16.699, 17.163, -0.027]);
  // stesso risultato con lo storico già «aperto» { at, dTs, dCl }
  assert.deepEqual(closeFromDaily({ at: REAL.boeing.at, dTs: REAL.boeing.value.dTs, dCl: REAL.boeing.value.dCl }, S), b);
  // la voce da salvare porta l'ora di raccolta dello storico, e per la regola è la chiusura di venerdì
  const e = closeEntry(REAL.boeing, S);
  assert.deepEqual([e.at, e.value], [REAL.boeing.at, b]);
  const reading = lsReading(e, SAT);
  assert.deepEqual([reading.state, reading.why, reading.price, readingLabel(reading)], ['close', 'daily', 155.67, 'chiusura LS ven 04/12']);
  assert.equal(lsReading(e, at('2026-12-07T06:31:00Z')).state, 'wait'); // lunedì a borsa aperta non vale più
});

test('chiusura dallo storico: solo storici raccolti almeno 60 minuti dopo la chiusura', () => {
  assert.equal(FRESH.histMarginMin, 60);
  const pts = REAL.boeing.value.dTs.map((t, k) => [t, REAL.boeing.value.dCl[k]]);
  assert.equal(closeFromDaily(hist(CLOSE + 61 * MIN, pts), S).price, 155.67);
  assert.equal(closeFromDaily(hist(CLOSE + 60 * MIN, pts), S).price, 155.67);
  assert.equal(closeFromDaily(hist(CLOSE + 59 * MIN, pts), S), null);
  assert.equal(explainClose(hist(CLOSE + 59 * MIN, pts), S).why, 'early');
  assert.equal(closeFromDaily(hist(CLOSE + 1, pts), S), null);
  assert.equal(closeFromDaily(hist(CLOSE - 1, pts), S), null);
  // Leonardo: raccolto a borsa aperta (55,715 alle 16:03Z; la seduta ha chiuso altrove): escluso sempre
  assert.equal(closeFromDaily(REAL.leonardo, S), null);
  assert.equal(explainClose(REAL.leonardo, S).why, 'early');
  assert.equal(closeEntry(REAL.leonardo, S), null);
});

test('chiusura dallo storico: serve il punto della seduta e il giorno feriale immediatamente precedente', () => {
  const late = CLOSE + 3 * 3600e3;
  // storico fermo a domenica 29/11: nessun punto di venerdì 4/12
  assert.equal(explainClose({ ...REAL.stopped, at: late }, S).why, 'noday');
  assert.equal(closeFromDaily({ ...REAL.stopped, at: late }, S), null);
  // manca giovedì 3/12: il riferimento sarebbe mercoledì, la variazione coprirebbe due giorni → nessuna chiusura
  const noThu = hist(late, [[1796083200, 159.88], [1796169600, 159.54], [1796421601, 155.67]]);
  assert.equal(explainClose(noThu, S).why, 'gap');
  assert.equal(closeFromDaily(noThu, S), null);
  // solo il punto della seduta
  assert.equal(explainClose(hist(late, [[1796421601, 155.67]]), S).why, 'gap');
  // lunedì: tra venerdì e lunedì ci sono i punti indicativi di sabato e domenica; il riferimento è venerdì
  const monS = lsSession(at('2026-12-08T03:00:00Z')); // martedì mattina prima dell'apertura: vale la seduta di lunedì 7/12
  assert.deepEqual([monS.day, monS.open], ['2026-12-07', false]);
  const mon = hist(at('2026-12-07T23:30:00Z'), [[sec('2026-12-03T00:00:00Z'), 100], [sec('2026-12-04T00:00:00Z'), 102], [sec('2026-12-05T00:00:00Z'), 102.5], [sec('2026-12-06T00:00:00Z'), 103], [sec('2026-12-07T22:00:31Z'), 104.04]]);
  const m = closeFromDaily(mon, monS);
  assert.deepEqual([m.price, m.previousClose, +m.changePct.toFixed(4), iso(m.marketTime * 1000)], [104.04, 102, 0.02, '2026-12-07T22:00:00.000Z']);
  // lunedì senza il punto di venerdì: i punti del fine settimana non fanno da riferimento
  assert.equal(explainClose(hist(at('2026-12-07T23:30:00Z'), [[sec('2026-12-03T00:00:00Z'), 100], [sec('2026-12-05T00:00:00Z'), 102.5], [sec('2026-12-06T00:00:00Z'), 103], [sec('2026-12-07T22:00:31Z'), 104.04]]), monS).why, 'gap');
  // un punto con l'orario oltre la chiusura (dopo le 23:05 di Berlino) non è la chiusura della seduta
  assert.equal(explainClose(hist(late, [[1796256000, 160.4], [sec('2026-12-04T22:30:00Z'), 155.67]]), S).why, 'noday');
  // valori non validi
  assert.equal(explainClose(hist(late, [[1796256000, 0], [1796421601, 155.67]]), S).why, 'price');
  assert.equal(explainClose(hist(late, [[1796256000, 160.4], [1796421601, NaN]]), S).why, 'price');
});

test('chiusura dallo storico: mai a borsa aperta, mai nei giorni dubbi, mai senza dati', () => {
  assert.equal(explainClose(REAL.boeing, lsSession(at('2026-12-04T15:00:00Z'))).why, 'session'); // seduta aperta
  assert.equal(closeFromDaily(REAL.boeing, lsSession(at('2026-12-07T10:00:00Z'))), null); // lunedì a borsa aperta
  assert.equal(explainClose(REAL.boeing, null).why, 'session');
  for (const h of [null, undefined, {}, { at: 1 }, { at: SAT, value: {} }, { at: SAT, dTs: [1], dCl: [] }, { at: 'x', value: { dTs: [], dCl: [] } }]) assert.equal(explainClose(h, S).why, 'hist');
  // seduta dubbia (venerdì 25/12): niente; lunedì 28/12 il giorno feriale precedente è il 25, dubbio: niente
  const xmasS = lsSession(at('2026-12-26T12:00:00Z'));
  assert.equal(xmasS.doubt, true);
  assert.equal(explainClose(hist(at('2026-12-26T10:00:00Z'), [[sec('2026-12-24T00:00:00Z'), 100], [sec('2026-12-25T00:00:00Z'), 101]]), xmasS).why, 'festa');
  const afterS = lsSession(at('2026-12-29T03:00:00Z'));
  assert.deepEqual([afterS.day, afterS.doubt, afterS.open], ['2026-12-28', false, false]);
  assert.equal(explainClose(hist(at('2026-12-28T23:30:00Z'), [[sec('2026-12-23T00:00:00Z'), 99], [sec('2026-12-25T00:00:00Z'), 100], [sec('2026-12-28T22:00:10Z'), 101]]), afterS).why, 'festa');
  // martedì 29/12 il riferimento è lunedì 28: si torna alla normalità
  const tueS = lsSession(at('2026-12-30T03:00:00Z'));
  assert.equal(closeFromDaily(hist(at('2026-12-29T23:30:00Z'), [[sec('2026-12-28T00:00:00Z'), 101], [sec('2026-12-29T22:00:10Z'), 102.01]]), tueS).previousClose, 101);
});

test('chiusura dallo storico: estate (chiusura alle 21:00 UTC)', () => {
  const sumS = lsSession(at('2026-07-02T03:00:00Z'));
  assert.deepEqual([sumS.day, iso(sumS.closeAt)], ['2026-07-01', '2026-07-01T21:00:00.000Z']);
  const pts = [[sec('2026-06-29T00:00:00Z'), 49], [sec('2026-06-30T00:00:00Z'), 50], [sec('2026-07-01T21:00:03Z'), 51]];
  const c = closeFromDaily(hist(at('2026-07-01T22:01:00Z'), pts), sumS);
  assert.deepEqual([c.price, c.previousClose, +c.changePct.toFixed(4), iso(c.marketTime * 1000)], [51, 50, 0.02, '2026-07-01T21:00:00.000Z']);
  assert.equal(closeFromDaily(hist(at('2026-07-01T21:59:00Z'), pts), sumS), null); // 59 minuti dopo la chiusura estiva
  // con la regola fissa di prima (22:00 UTC) uno storico delle 21:30Z sarebbe stato «prima della chiusura»: qui è dopo, ma entro il margine
  assert.equal(explainClose(hist(at('2026-07-01T21:30:00Z'), pts), sumS).why, 'early');
  assert.equal(lsReading(closeEntry(hist(at('2026-07-01T22:01:00Z'), pts), sumS), at('2026-07-02T03:00:00Z')).state, 'close');
});
