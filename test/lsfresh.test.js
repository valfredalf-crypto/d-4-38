// Regola «prezzi e variazioni di oggi = LS Exchange»: orologio di seduta, orario dei punti, stati di una lettura, etichette.
// Solo funzioni pure e dati scritti qui dentro: nessuna richiesta di rete.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import {
  FRESH, SESSION, DOUBT_DAYS, KINDS, berlinWall, wallToUtc, lsSession, sessionOfDay, prevSessionDay, kindOf, lsPoint, lsReading, noLsReading, readingValid,
  lsClock, lsDayLabel, sessionDayLabel, lsMoney, readingLabel, waitReason, lastLabel, readingText,
} from '../lib/lsfresh.js';

const MIN = 60e3;
const HOUR = 3600e3;
const at = (s) => Date.parse(s);
const iso = (ms) => new Date(ms).toISOString();

// Voci reali della memoria del PC (seduta di venerdì 4/12/2026), copiate come sono salvate: formato di prima, senza `kind`
const q = (atMs, id, price, changePct, marketTime) => ({ at: atMs, value: { symbol: `LS:${id}`, currency: 'EUR', price, priceEur: price, changePct, marketTime } });
const REAL = {
  boeing: q(1796420836332, 44606, 156.44, -0.024688279301745664, 1796424300), // letta alle 21:47:16Z, punto scritto «22:45:00Z»
  dws: q(1796419005046, 34205, 12.135, -0.002466091245376001, 1796422500), // letta alle 21:16:45Z, punto scritto «22:15:00Z»
  booking: q(1796419730657, 581388, 137.925, 0.010069571585499926, 1796422920), // letta alle 21:28:50Z: +1,01%, la chiusura vera è +1,72%
  leonardo: q(1796419927708, 41969, 55.405, -0.006099201722127523, 1796423040), // letta alle 21:32:07Z
  rolls: q(1796419938140, 67250, 16.699, -0.02703490065839298, 1796423220), // letta alle 21:32:18Z
  boozAllen: q(1796426504339, 883065, 94.21, 0.03927192498621057, 1796425200), // letta alle 23:21:44Z (dopo la chiusura), punto alle 23:00:00 locali
  atClose: q(1796418137733, 154155, 69.85, -0.007107320540156392, 1796421600), // letta alle 21:02:17Z con il punto alle 22:00:00 locali: NON è una chiusura
  oldPoint: q(1796385371340, 1771502, 4.873, -0.8039034205231388, 1795416780), // letta venerdì alle 11:56Z: punto del 23/11, −80,39%
  flatOld: q(1796418028216, 3193553, 5.0764, 0, 1796029080), // letta venerdì alle 21:00Z: punto del 30/11, variazione 0
  sundayPoint: q(1796420825605, 1621605, 12.122, 0, 1795978800), // letta venerdì alle 21:47Z: ultimo prezzo LS di domenica 29/11
};
const withKind = (e, kind) => ({ at: e.at, value: { ...e.value, kind } });

// Lettura finta: fatta `ago` minuti prima di `now`, su un punto vecchio di `pointAge` minuti alla lettura (orario scritto come fa LS)
function reading(now, ago, pointAge = 2, extra = {}) {
  const readAt = now - ago * MIN;
  return { at: readAt, value: { price: 10, priceEur: 10, changePct: 0.0123, marketTime: berlinWall(readAt - pointAge * MIN) / 1000, kind: 'intraday', ...extra } };
}
const state = (e, now) => {
  const r = lsReading(e, now);
  return `${r.state}:${r.why}`;
};

test('regola LS: limiti decisi (30 minuti, 3 ore, 15 minuti del punto, 60 minuti di margine, 2 minuti di orologio)', () => {
  assert.deepEqual([FRESH.liveMin, FRESH.greyMin, FRESH.pointMin, FRESH.histMarginMin, FRESH.clockSkewMin, FRESH.lateMin], [30, 180, 15, 60, 2, 120]);
  assert.deepEqual([SESSION.zone, SESSION.openMin, SESSION.closeMin], ['Europe/Berlin', 450, 1380]);
  assert.deepEqual([...DOUBT_DAYS], ['12-24', '12-25', '12-31', '01-01']);
  assert.deepEqual([...KINDS], ['intraday', 'close', 'hist']);
  assert.throws(() => {
    'use strict';
    FRESH.liveMin = 60;
  });
});

test('ora di Berlino: inverno +1 h, estate +2 h, andata e ritorno anche nei giorni del cambio dell’ora', () => {
  assert.equal(iso(berlinWall(at('2026-12-04T21:45:00Z'))), '2026-12-04T22:45:00.000Z');
  assert.equal(iso(berlinWall(at('2026-07-01T14:30:00Z'))), '2026-07-01T16:30:00.000Z');
  assert.equal(iso(wallToUtc(at('2026-12-04T22:45:00Z'))), '2026-12-04T21:45:00.000Z');
  assert.equal(iso(wallToUtc(at('2026-07-01T16:30:00Z'))), '2026-07-01T14:30:00.000Z');
  // 29/3/2026: alle 02:00 di Berlino si passa alle 03:00; 25/10/2026: alle 03:00 si torna alle 02:00
  assert.equal(iso(wallToUtc(at('2026-03-29T01:30:00Z'))), '2026-03-29T00:30:00.000Z');
  assert.equal(iso(wallToUtc(at('2026-03-29T03:30:00Z'))), '2026-03-29T01:30:00.000Z');
  assert.equal(iso(wallToUtc(at('2026-10-25T01:30:00Z'))), '2026-10-24T23:30:00.000Z');
  assert.equal(iso(wallToUtc(at('2026-10-25T03:30:00Z'))), '2026-10-25T02:30:00.000Z');
  for (const s of ['2026-01-15T10:00:00Z', '2026-03-30T05:31:00Z', '2026-07-01T05:30:00Z', '2026-10-26T06:30:00Z', '2027-03-29T12:00:00Z']) assert.equal(wallToUtc(berlinWall(at(s))), at(s), s);
});

test('orario di un punto di LS: UNA funzione, intraday = ora di Berlino scritta come UTC, storico e chiusure = UTC vero', () => {
  // inverno, casi reali: Boeing letta alle 21:47:16Z con il punto «22:45:00Z» → punto vero 21:45:00Z (2 minuti prima della lettura)
  assert.deepEqual(lsPoint(REAL.boeing.value.marketTime, 'intraday'), { at: at('2026-12-04T21:45:00Z'), day: '2026-12-04' });
  assert.deepEqual(lsPoint(REAL.dws.value.marketTime, 'intraday'), { at: at('2026-12-04T21:15:00Z'), day: '2026-12-04' });
  assert.ok(REAL.boeing.at - lsPoint(REAL.boeing.value.marketTime, 'intraday').at > 0); // senza la conversione il punto sarebbe «dopo» la lettura
  // estate: +2 h
  assert.deepEqual(lsPoint(at('2026-07-01T16:30:00Z') / 1000, 'intraday'), { at: at('2026-07-01T14:30:00Z'), day: '2026-07-01' });
  assert.deepEqual(lsPoint(at('2026-07-01T23:00:00Z') / 1000, 'intraday'), { at: at('2026-07-01T21:00:00Z'), day: '2026-07-01' });
  // storico giornaliero (valori reali di Boeing): giorno concluso alle 00:00:00Z, giorno in corso con l'ora UTC vera
  assert.deepEqual(lsPoint(1796256000, 'hist'), { at: at('2026-12-03T00:00:00Z'), day: '2026-12-03' });
  assert.deepEqual(lsPoint(1796421601, 'hist'), { at: at('2026-12-04T22:00:01Z'), day: '2026-12-04' });
  // estate: il giorno è quello di Berlino anche quando l'UTC è ancora al giorno prima (00:30 di sabato a Berlino = 22:30Z di venerdì)
  assert.deepEqual(lsPoint(at('2026-07-03T22:30:00Z') / 1000, 'hist'), { at: at('2026-07-03T22:30:00Z'), day: '2026-07-04' });
  assert.deepEqual(lsPoint(at('2026-07-01T00:00:00Z') / 1000, 'hist'), { at: at('2026-07-01T00:00:00Z'), day: '2026-07-01' });
  // chiusura ricavata dallo storico: orario = chiusura della seduta in UTC vero, inverno ed estate
  assert.deepEqual(lsPoint(at('2026-12-04T22:00:00Z') / 1000, 'close'), { at: at('2026-12-04T22:00:00Z'), day: '2026-12-04' });
  assert.deepEqual(lsPoint(at('2026-07-01T21:00:00Z') / 1000, 'close'), { at: at('2026-07-01T21:00:00Z'), day: '2026-07-01' });
  for (const bad of [null, undefined, 0, -5, NaN, 'abc', 1e300]) assert.equal(lsPoint(bad, 'intraday'), null);
  assert.equal(lsPoint(1796424300, 'altro'), null);
  assert.equal(lsPoint(1796424300, undefined), null);
});

test('orologio di seduta: lunedì–venerdì 07:30–23:00 di Berlino, con ora legale', () => {
  const S = (s) => {
    const x = lsSession(at(s));
    return [x.day, iso(x.openAt), iso(x.closeAt), x.open, x.doubt];
  };
  // sabato: vale la seduta di venerdì, chiusa
  assert.deepEqual(S('2026-12-05T13:00:00Z'), ['2026-12-04', '2026-12-04T06:30:00.000Z', '2026-12-04T22:00:00.000Z', false, false]);
  assert.deepEqual(S('2026-12-06T20:00:00Z').slice(0, 1).concat(S('2026-12-06T20:00:00Z')[3]), ['2026-12-04', false]); // domenica
  // lunedì prima delle 07:30 di Berlino: ancora venerdì; un minuto dopo l'apertura: lunedì, aperta
  assert.deepEqual([S('2026-12-07T06:15:00Z')[0], S('2026-12-07T06:15:00Z')[3]], ['2026-12-04', false]);
  assert.deepEqual([S('2026-12-07T06:29:59Z')[0], S('2026-12-07T06:29:59Z')[3]], ['2026-12-04', false]);
  assert.deepEqual([S('2026-12-07T06:30:00Z')[0], S('2026-12-07T06:30:00Z')[3]], ['2026-12-07', true]);
  assert.deepEqual([S('2026-12-07T06:31:00Z')[0], S('2026-12-07T06:31:00Z')[3]], ['2026-12-07', true]);
  // limiti della seduta: aperta fino alle 22:59:59 di Berlino, chiusa dalle 23:00:00
  assert.equal(lsSession(at('2026-12-04T21:59:59Z')).open, true);
  assert.deepEqual([S('2026-12-04T22:00:00Z')[0], S('2026-12-04T22:00:00Z')[3]], ['2026-12-04', false]);
  assert.deepEqual([S('2026-12-04T23:30:00Z')[0], S('2026-12-04T23:30:00Z')[3]], ['2026-12-04', false]); // 00:30 di sabato a Berlino
  // estate: 07:30–23:00 di Berlino = 05:30–21:00 UTC
  assert.deepEqual(S('2026-07-01T05:45:00Z'), ['2026-07-01', '2026-07-01T05:30:00.000Z', '2026-07-01T21:00:00.000Z', true, false]);
  assert.equal(lsSession(at('2026-07-01T21:30:00Z')).open, false);
  assert.equal(lsSession(at('2026-07-01T05:29:00Z')).day, '2026-06-30');
  // lunedì dopo il cambio dell'ora (29/3/2026), 07:00 di Berlino: vale ancora venerdì 27, chiuso alle 22:00 UTC; alle 07:31 apre con l'ora estiva
  assert.deepEqual(S('2026-03-30T05:00:00Z'), ['2026-03-27', '2026-03-27T06:30:00.000Z', '2026-03-27T22:00:00.000Z', false, false]);
  assert.deepEqual(S('2026-03-30T05:31:00Z'), ['2026-03-30', '2026-03-30T05:30:00.000Z', '2026-03-30T21:00:00.000Z', true, false]);
  // lunedì dopo il ritorno all'ora solare (25/10/2026): venerdì 23 chiudeva alle 21:00 UTC, lunedì 26 apre alle 06:30 UTC
  assert.deepEqual(S('2026-10-26T06:29:00Z'), ['2026-10-23', '2026-10-23T05:30:00.000Z', '2026-10-23T21:00:00.000Z', false, false]);
  assert.deepEqual(S('2026-10-26T06:30:00Z'), ['2026-10-26', '2026-10-26T06:30:00.000Z', '2026-10-26T22:00:00.000Z', true, false]);
  assert.equal(lsSession(NaN), null);
  assert.ok(Object.isFrozen(lsSession(at('2026-12-04T12:00:00Z'))));
});

test('orologio di seduta: giorni dubbi (24, 25, 31 dicembre, 1 gennaio) segnati, mai trattati come una seduta normale', () => {
  const S = (s) => lsSession(at(s));
  assert.deepEqual([S('2026-12-23T12:00:00Z').day, S('2026-12-23T12:00:00Z').doubt], ['2026-12-23', false]);
  // giovedì 24/12 prima delle 07:30 di Berlino: vale ancora mercoledì 23, seduta normale chiusa
  assert.deepEqual([S('2026-12-24T05:00:00Z').day, S('2026-12-24T05:00:00Z').doubt, S('2026-12-24T05:00:00Z').open], ['2026-12-23', false, false]);
  assert.deepEqual([S('2026-12-24T09:00:00Z').day, S('2026-12-24T09:00:00Z').doubt], ['2026-12-24', true]);
  assert.deepEqual([S('2026-12-25T12:00:00Z').day, S('2026-12-25T12:00:00Z').doubt], ['2026-12-25', true]);
  // sabato 26 e domenica 27: l'ultima seduta è il 25, dubbia; lunedì 28 dalle 07:30 si torna alla normalità
  assert.deepEqual([S('2026-12-26T12:00:00Z').day, S('2026-12-26T12:00:00Z').doubt], ['2026-12-25', true]);
  assert.deepEqual([S('2026-12-28T06:29:00Z').day, S('2026-12-28T06:29:00Z').doubt], ['2026-12-25', true]);
  assert.deepEqual([S('2026-12-28T06:31:00Z').day, S('2026-12-28T06:31:00Z').doubt, S('2026-12-28T06:31:00Z').open], ['2026-12-28', false, true]);
  assert.equal(S('2026-12-31T12:00:00Z').doubt, true); // giovedì
  assert.equal(S('2027-01-01T12:00:00Z').doubt, true); // venerdì
  assert.deepEqual([S('2027-01-04T07:00:00Z').day, S('2027-01-04T07:00:00Z').doubt], ['2027-01-04', false]);
});

test('giorno feriale precedente e seduta di un giorno dato', () => {
  assert.equal(prevSessionDay('2026-12-07'), '2026-12-04'); // lunedì → venerdì
  assert.equal(prevSessionDay('2026-12-04'), '2026-12-03');
  assert.equal(prevSessionDay('2026-12-06'), '2026-12-04'); // domenica → venerdì
  assert.equal(prevSessionDay('2027-01-01'), '2026-12-31');
  assert.equal(prevSessionDay('non una data'), null);
  assert.deepEqual(sessionOfDay('2026-12-04'), { day: '2026-12-04', openAt: at('2026-12-04T06:30:00Z'), closeAt: at('2026-12-04T22:00:00Z'), doubt: false });
  assert.deepEqual(sessionOfDay('2026-07-01'), { day: '2026-07-01', openAt: at('2026-07-01T05:30:00Z'), closeAt: at('2026-07-01T21:00:00Z'), doubt: false });
  assert.equal(sessionOfDay('2026-12-25').doubt, true);
  assert.equal(sessionOfDay('2026-12-05'), null); // sabato
  assert.equal(sessionOfDay('boh'), null);
});

test('tipo di una voce: scritto dal raccoglitore; senza tipo vale come lettura intraday, mai dedotta come chiusura', () => {
  assert.equal(kindOf({ value: { kind: 'intraday' } }), 'intraday');
  assert.equal(kindOf({ value: { kind: 'close' } }), 'close');
  assert.equal(kindOf({ value: { kind: 'hist' } }), 'hist');
  assert.equal(kindOf({ value: {} }), 'intraday');
  assert.equal(kindOf(REAL.atClose), 'intraday'); // punto alle 22:00:00 e nessun tipo: resta una lettura
  assert.equal(kindOf({ value: { kind: 'boh' } }), null);
});

test('borsa aperta: numero pieno entro 30 minuti, grigio fino a 3 ore, poi in attesa', () => {
  const now = at('2026-12-04T15:00:00Z');
  assert.equal(state(reading(now, 5), now), 'live:live');
  assert.equal(state(reading(now, 29), now), 'live:live');
  assert.equal(state(reading(now, 30), now), 'live:live'); // esattamente 30 minuti: ancora pieno
  assert.equal(state(reading(now, 31), now), 'grey:aged');
  assert.equal(state(reading(now, 179), now), 'grey:aged'); // 2 ore e 59
  assert.equal(state(reading(now, 180), now), 'grey:aged'); // esattamente 3 ore
  assert.equal(state(reading(now, 181), now), 'wait:old'); // 3 ore e 01
  const r = lsReading(reading(now, 5), now);
  assert.deepEqual([r.price, r.changePct, iso(r.pointAt), iso(r.readAt), r.day, r.kind, r.legacy, r.last], [10, 0.0123, '2026-12-04T14:53:00.000Z', '2026-12-04T14:55:00.000Z', '2026-12-04', 'intraday', false, null]);
  // in attesa: nessun numero, ma resta l'ultimo prezzo LS noto con l'ora del suo punto
  const w = lsReading(reading(now, 181), now);
  assert.deepEqual([w.price, w.changePct, w.last], [null, null, { price: 10, at: now - 183 * MIN }]);
  // variazione che LS non ha dato: il prezzo si mostra, la variazione resta vuota (mai NaN)
  const n = lsReading(reading(now, 5, 2, { changePct: null }), now);
  assert.deepEqual([n.state, n.price, n.changePct], ['live', 10, null]);
  assert.equal(lsReading(reading(now, 5, 2, { changePct: NaN }), now).changePct, null);
  // prezzo solo in priceEur (come nei dati pubblicati)
  assert.equal(lsReading({ at: now - 5 * MIN, value: { priceEur: 7.5, changePct: 0.01, marketTime: berlinWall(now - 6 * MIN) / 1000, kind: 'intraday' } }, now).price, 7.5);
});

test('borsa aperta: prezzo fermo (punto più vecchio di 15 minuti alla lettura) in grigio', () => {
  const now = at('2026-12-04T15:00:00Z');
  assert.equal(state(reading(now, 5, 14), now), 'live:live');
  assert.equal(state(reading(now, 5, 15), now), 'live:live'); // esattamente 15 minuti
  assert.equal(state(reading(now, 5, 16), now), 'grey:stale');
  assert.equal(state(reading(now, 5, 300), now), 'grey:stale'); // punto di 5 ore fa ma della seduta di oggi
  assert.equal(state(reading(now, 40, 16), now), 'grey:aged');
  assert.equal(state(reading(now, 181, 16), now), 'wait:old');
  // punto di prima dell'apertura (07:30 di Berlino = 06:30Z): non è un prezzo della seduta
  const early = at('2026-12-04T06:40:00Z');
  assert.equal(state(reading(early, 2, 7), early), 'live:live'); // punto delle 06:31Z
  assert.equal(state(reading(early, 2, 8), early), 'live:live'); // punto delle 06:30:00Z esatte
  assert.equal(state(reading(early, 2, 9), early), 'wait:nopoint'); // punto delle 06:29Z
});

test('borsa aperta: orologio sbagliato → in attesa, motivo «orologio»', () => {
  const now = at('2026-12-04T15:00:00Z');
  assert.equal(state(reading(now, -5), now), 'wait:clock'); // lettura 5 minuti nel futuro
  assert.equal(state(reading(now, -3), now), 'wait:clock');
  assert.equal(state(reading(now, -2), now), 'live:live'); // entro i 2 minuti di tolleranza
  assert.equal(state(reading(now, -1), now), 'live:live');
  assert.equal(waitReason(lsReading(reading(now, -5), now)), 'orologio');
  // punto di LS «dopo» la lettura: l'orologio del PC è indietro
  assert.equal(state(reading(now, 5, -2), now), 'live:live');
  assert.equal(state(reading(now, 5, -3), now), 'wait:clock');
  // orario intraday scritto in UTC vero invece che di Berlino: il punto risulta un'ora più vecchio, mai «pieno» per errore
  assert.equal(state({ at: now - 5 * MIN, value: { price: 10, changePct: 0, marketTime: (now - 6 * MIN) / 1000, kind: 'intraday' } }, now), 'grey:stale');
  assert.equal(lsReading(reading(now, 5), NaN).why, 'clock');
});

test('borsa aperta: punti che non sono della seduta di oggi non diventano mai il valore di oggi (casi reali)', () => {
  const fri = at('2026-12-04T12:00:00Z');
  // −80,39% «di oggi» con il punto del 23/11: letta venerdì alle 11:56Z
  const a = lsReading(REAL.oldPoint, fri);
  assert.deepEqual([a.state, a.why, a.price, a.changePct, a.legacy], ['wait', 'nopoint', null, null, true]);
  assert.equal(a.last.price, 4.873);
  assert.equal(state(withKind(REAL.oldPoint, 'hist'), fri), 'wait:nopoint');
  // punto del 30/11 con variazione 0, letto venerdì alle 21:00Z; ultimo prezzo LS di domenica 29/11 letto venerdì alle 21:47Z
  assert.equal(state(REAL.flatOld, at('2026-12-04T21:05:00Z')), 'wait:nopoint');
  assert.equal(state(REAL.sundayPoint, at('2026-12-04T21:50:00Z')), 'wait:nopoint');
  // tipo «hist» (nessun prezzo nella seduta) anche se l'ultimo punto dello storico è di oggi
  assert.equal(state({ at: fri - 5 * MIN, value: { price: 10, changePct: 0.01, marketTime: (fri - 7 * MIN) / 1000, kind: 'hist' } }, fri), 'wait:nopoint');
  // lettura di ieri vista oggi a borsa aperta; chiusura di ieri (tipo close) vista oggi a borsa aperta
  assert.equal(state(REAL.boeing, at('2026-12-07T10:00:00Z')), 'wait:old');
  assert.equal(state({ at: at('2026-12-04T23:30:00Z'), value: { price: 10, changePct: 0.01, marketTime: at('2026-12-04T22:00:00Z') / 1000, kind: 'close' } }, at('2026-12-07T10:00:00Z')), 'wait:old');
  // lunedì: lettura delle 06:10Z (prima dell'apertura) su un punto delle 07:09 di Berlino
  const pre = { at: at('2026-12-07T06:10:00Z'), value: { price: 10, changePct: 0.01, marketTime: at('2026-12-07T07:09:00Z') / 1000, kind: 'intraday' } };
  assert.equal(state(pre, at('2026-12-07T06:15:00Z')), 'wait:nopoint'); // vale ancora la seduta di venerdì: il punto è di lunedì
  assert.equal(state(pre, at('2026-12-07T06:35:00Z')), 'wait:old'); // seduta di lunedì: letta prima dell'apertura
});

test('voci non valide, tipo sconosciuto, marchio del controllo', () => {
  const now = at('2026-12-04T15:00:00Z');
  for (const e of [null, undefined, {}, { at: now }, { at: now, value: null }, { at: now, value: {} }, { at: now, value: { price: 0, marketTime: 1 } }, { at: now, value: { price: -3 } }, { at: now, value: { price: NaN } }, { at: now, value: { price: '10' } }, { value: { price: 10 } }, { at: 'ieri', value: { price: 10 } }, 'testo', 42]) {
    const r = lsReading(e, now);
    assert.deepEqual([r.state, r.why, r.price, r.changePct, r.last], ['wait', 'none', null, null, null]);
  }
  assert.equal(state(reading(now, 5, 2, { kind: 'boh' }), now), 'wait:kind');
  assert.equal(state({ at: now - 5 * MIN, value: { price: 10, changePct: 0.01, kind: 'intraday' } }, now), 'wait:nopoint'); // senza orario del punto
  const f = lsReading(reading(now, 5, 2, { flag: 'ref' }), now);
  assert.deepEqual([f.state, f.why, f.flag, f.price, f.changePct, f.last.price], ['wait', 'flag', 'ref', null, null, 10]);
});

test('estate: stessi limiti con l’ora legale (+2 h)', () => {
  const now = at('2026-07-01T10:00:00Z'); // mezzogiorno a Berlino
  const e = reading(now, 5);
  assert.equal(iso(e.value.marketTime * 1000), '2026-07-01T11:53:00.000Z'); // 09:53Z scritto come ora di Berlino
  const r = lsReading(e, now);
  assert.deepEqual([r.state, iso(r.pointAt), readingLabel(r)], ['live', '2026-07-01T09:53:00.000Z', 'LS 11:53']);
  assert.equal(state(reading(now, 31), now), 'grey:aged');
  assert.equal(state(reading(now, 5, 16), now), 'grey:stale');
  // un punto scritto con +1 h (regola invernale applicata d'estate) risulterebbe vecchio di un'ora in più: mai «pieno» per errore
  assert.equal(state({ at: now - 5 * MIN, value: { price: 10, changePct: 0, marketTime: (now - 7 * MIN + HOUR) / 1000, kind: 'intraday' } }, now), 'grey:stale');
  // 05:35Z: aperta da 5 minuti (07:35 di Berlino); la sera chiusa dalle 21:00Z
  const morning = at('2026-07-01T05:35:00Z');
  assert.equal(state(reading(morning, 2, 1), morning), 'live:live');
  const evening = at('2026-07-01T21:30:00Z');
  assert.equal(state(reading(evening, 20, 11), evening), 'close:read'); // letta alle 21:10Z, dopo la chiusura delle 21:00Z, ultimo punto alle 22:59 di Berlino
  assert.equal(state(reading(evening, 20, 1), evening), 'wait:nopoint'); // punto delle 23:09 di Berlino: dopo la chiusura, non è della seduta
  assert.equal(state(reading(evening, 40, 1), evening), 'grey:preclose'); // letta alle 20:50Z
});

test('borsa chiusa: lettura fatta prima della chiusura in grigio, mai come chiusura (casi reali)', () => {
  const sat = at('2026-12-05T13:00:00Z');
  for (const k of ['boeing', 'dws', 'booking', 'leonardo', 'rolls']) assert.equal(state(REAL[k], sat), 'grey:preclose', k);
  const b = lsReading(REAL.boeing, sat);
  assert.deepEqual([b.price, b.changePct, iso(b.pointAt), iso(b.readAt), b.day], [156.44, -0.024688279301745664, '2026-12-04T21:45:00.000Z', '2026-12-04T21:47:16.332Z', '2026-12-04']);
  assert.equal(readingLabel(b), 'letto prima della chiusura alle 22:47');
  assert.equal(readingValid(b), false); // Booking: +1,01% letto alle 22:28 contro +1,72% di chiusura: mai in classifiche o segnali
  // lettura vera delle 21:02Z con il punto alle 22:00:00 locali: per la regola di prima era una «chiusura ricostruita»
  assert.equal(state(REAL.atClose, sat), 'grey:preclose');
  // anche con il tipo scritto
  assert.equal(state(withKind(REAL.boeing, 'intraday'), sat), 'grey:preclose');
  // entro 3 ore dalla chiusura (come a borsa aperta); più vecchia: in attesa
  const mk = (readIso) => ({ at: at(readIso), value: { price: 10, changePct: 0.01, marketTime: berlinWall(at(readIso) - 2 * MIN) / 1000, kind: 'intraday' } });
  assert.equal(state(mk('2026-12-04T21:59:00Z'), sat), 'grey:preclose');
  assert.equal(state(mk('2026-12-04T19:01:00Z'), sat), 'grey:preclose'); // 2 ore e 59 prima della chiusura
  assert.equal(state(mk('2026-12-04T19:00:00Z'), sat), 'grey:preclose');
  assert.equal(state(mk('2026-12-04T18:59:00Z'), sat), 'wait:old'); // 3 ore e 01
  // subito dopo la chiusura la lettura delle 22:50 di Berlino passa da piena a grigia
  assert.equal(state(mk('2026-12-04T21:50:00Z'), at('2026-12-04T21:59:00Z')), 'live:live');
  assert.equal(state(mk('2026-12-04T21:50:00Z'), at('2026-12-04T22:00:00Z')), 'grey:preclose');
});

test('borsa chiusa: chiusura = lettura fatta dopo la chiusura, entro 2 ore', () => {
  const sat = at('2026-12-05T13:00:00Z');
  // Booz Allen, letta alle 23:21:44Z con l'ultimo punto alle 23:00 locali: +3,93%
  const r = lsReading(REAL.boozAllen, sat);
  assert.deepEqual([r.state, r.why, r.price, r.changePct, iso(r.pointAt), r.day], ['close', 'read', 94.21, 0.03927192498621057, '2026-12-04T22:00:00.000Z', '2026-12-04']);
  assert.equal(readingLabel(r), 'chiusura LS ven 04/12');
  assert.equal(readingValid(r), true);
  const mk = (readIso, pointWallIso, extra = {}) => ({ at: at(readIso), value: { price: 10, changePct: 0.01, marketTime: at(pointWallIso) / 1000, ...extra } });
  assert.equal(state(mk('2026-12-04T22:10:00Z', '2026-12-04T22:59:00Z'), sat), 'close:read');
  assert.equal(state(mk('2026-12-04T22:00:00Z', '2026-12-04T22:59:00Z'), sat), 'close:read'); // letta all'istante della chiusura
  assert.equal(state(mk('2026-12-04T22:03:00Z', '2026-12-04T23:01:00Z'), sat), 'close:read'); // ultimo punto alle 23:01 locali (misurato)
  assert.equal(state(mk('2026-12-04T23:30:00Z', '2026-12-04T23:20:00Z'), sat), 'wait:nopoint'); // punto di dopo la chiusura: non è della seduta
  assert.equal(state(mk('2026-12-05T00:00:00Z', '2026-12-04T22:59:00Z'), sat), 'close:read'); // esattamente 2 ore dopo
  assert.equal(state(mk('2026-12-05T00:01:00Z', '2026-12-04T22:59:00Z'), sat), 'wait:late');
  // riletta sabato mattina: LS ha già azzerato il riferimento (5/12/2026: 0,00% invece di +3,23%)
  assert.equal(state(mk('2026-12-05T09:01:00Z', '2026-12-04T22:59:00Z', { changePct: 0 }), sat), 'wait:late');
  // punto indicativo del sabato
  assert.equal(state(mk('2026-12-05T08:00:00Z', '2026-12-05T09:00:00Z'), sat), 'wait:nopoint');
  // voce di prima «ricostruita» (orario 22:00:00Z, salvata sabato) senza tipo: nessuna deduzione, in attesa
  assert.equal(state(mk('2026-12-05T11:55:00Z', '2026-12-04T22:00:00Z'), sat), 'wait:late');
  // la chiusura di venerdì vale fino a lunedì alle 07:30 di Berlino, poi no
  assert.equal(state(REAL.boozAllen, at('2026-12-04T23:30:00Z')), 'close:read');
  assert.equal(state(REAL.boozAllen, at('2026-12-07T06:15:00Z')), 'close:read');
  assert.equal(state(REAL.boozAllen, at('2026-12-07T06:31:00Z')), 'wait:old');
});

test('borsa chiusa: chiusura ricavata dallo storico (tipo close) solo se lo storico è stato raccolto almeno 60 minuti dopo', () => {
  const sat = at('2026-12-05T13:00:00Z');
  const close = at('2026-12-04T22:00:00Z');
  const mk = (readAt, marketMs = close) => ({ at: readAt, value: { price: 155.67, priceEur: 155.67, previousClose: 160.4, changePct: 155.67 / 160.4 - 1, marketTime: marketMs / 1000, kind: 'close' } });
  assert.equal(state(mk(close + 61 * MIN), sat), 'close:daily');
  assert.equal(state(mk(close + 60 * MIN), sat), 'close:daily');
  assert.equal(state(mk(close + 59 * MIN), sat), 'wait:early');
  assert.equal(state(mk(close - 5 * HOUR), sat), 'wait:early'); // storico raccolto prima della chiusura
  assert.equal(state(mk(at('2026-12-05T11:55:00Z')), sat), 'close:daily');
  const r = lsReading(mk(close + 61 * MIN), sat);
  assert.deepEqual([r.price, +r.changePct.toFixed(6), iso(r.pointAt), readingLabel(r), readingText(r), readingValid(r)], [155.67, -0.029489, '2026-12-04T22:00:00.000Z', 'chiusura LS ven 04/12', 'Chiusura LS di venerdì 04/12', true]);
  // chiusura di un'altra seduta, o con un orario che non è la chiusura
  assert.equal(state(mk(at('2026-12-04T01:00:00Z'), at('2026-12-03T22:00:00Z')), sat), 'wait:old');
  assert.equal(state(mk(close + 61 * MIN, close - 60e3), sat), 'wait:old');
  assert.equal(state({ at: close + 61 * MIN, value: { price: 10, changePct: 0, kind: 'close' } }, sat), 'wait:old');
  // lunedì: fino alle 07:30 di Berlino resta, poi è la chiusura di una seduta passata
  assert.equal(state(mk(close + 61 * MIN), at('2026-12-07T06:15:00Z')), 'close:daily');
  assert.equal(state(mk(close + 61 * MIN), at('2026-12-07T06:31:00Z')), 'wait:old');
  // estate: la chiusura è alle 21:00Z; una «chiusura» scritta alle 22:00Z (regola di prima, fissa in UTC) non vale
  const sum = at('2026-07-02T03:00:00Z');
  assert.equal(state({ at: at('2026-07-01T22:30:00Z'), value: { price: 10, changePct: 0.01, marketTime: at('2026-07-01T21:00:00Z') / 1000, kind: 'close' } }, sum), 'close:daily');
  assert.equal(state({ at: at('2026-07-01T23:30:00Z'), value: { price: 10, changePct: 0.01, marketTime: at('2026-07-01T22:00:00Z') / 1000, kind: 'close' } }, sum), 'wait:old');
});

test('giorni dubbi: 24 e 25 dicembre 2026 (giovedì e venerdì) tutto in attesa, mai un punto del giorno prima come valore di oggi', () => {
  const xmasEve = at('2026-12-24T09:00:00Z'); // 10:00 di Berlino
  const today = reading(xmasEve, 5);
  const yesterdayClose = { at: at('2026-12-23T22:10:00Z'), value: { price: 10, changePct: 0.01, marketTime: at('2026-12-23T22:59:00Z') / 1000, kind: 'intraday' } };
  const yesterdayDaily = { at: at('2026-12-23T23:30:00Z'), value: { price: 10, changePct: 0.01, marketTime: at('2026-12-23T22:00:00Z') / 1000, kind: 'close' } };
  // prima delle 07:30 del 24 vale ancora la seduta normale del 23: chiusura di mercoledì
  const before = at('2026-12-24T05:00:00Z');
  assert.equal(state(yesterdayClose, before), 'close:read');
  assert.equal(state(yesterdayDaily, before), 'close:daily');
  assert.equal(readingLabel(lsReading(yesterdayClose, before)), 'chiusura LS mer 23/12');
  // dalle 07:30 del 24: in attesa, sia i punti di oggi sia la chiusura di ieri
  for (const now of [xmasEve, at('2026-12-24T23:00:00Z'), at('2026-12-25T12:00:00Z'), at('2026-12-26T12:00:00Z'), at('2026-12-28T06:00:00Z')]) {
    assert.equal(state(yesterdayClose, now), 'wait:festa', iso(now));
    assert.equal(state(yesterdayDaily, now), 'wait:festa', iso(now));
  }
  const r = lsReading(today, xmasEve);
  assert.deepEqual([r.state, r.why, r.price, r.changePct, waitReason(r), readingLabel(r)], ['wait', 'festa', null, null, 'festività', 'in attesa']);
  assert.equal(r.last.price, 10); // l'ultimo prezzo LS noto resta disponibile, in piccolo
  const xmas = at('2026-12-25T12:00:00Z');
  assert.equal(state(reading(xmas, 5), xmas), 'wait:festa');
  assert.equal(state({ at: at('2026-12-25T22:10:00Z'), value: { price: 10, changePct: 0.01, marketTime: at('2026-12-25T22:59:00Z') / 1000, kind: 'intraday' } }, at('2026-12-26T12:00:00Z')), 'wait:festa');
  // lunedì 28 a borsa aperta si torna alla regola normale
  const mon = at('2026-12-28T10:00:00Z');
  assert.equal(state(reading(mon, 5), mon), 'live:live');
  assert.equal(state(yesterdayClose, mon), 'wait:old');
  // 31 dicembre e 1 gennaio
  const nye = at('2026-12-31T12:00:00Z');
  assert.equal(state(reading(nye, 5), nye), 'wait:festa');
  assert.equal(state(reading(at('2027-01-01T12:00:00Z'), 5), at('2027-01-01T12:00:00Z')), 'wait:festa');
});

test('valore di oggi valido per classifiche, segnali e variazione pubblicata: solo numero pieno o chiusura', () => {
  assert.deepEqual(['live', 'close', 'grey', 'wait'].map((s) => readingValid({ state: s })), [true, true, false, false]);
  assert.equal(readingValid(null), false);
  assert.equal(readingValid(noLsReading()), false);
});

test('etichette: parole sempre uguali per i quattro stati', () => {
  const now = at('2026-12-04T15:00:00Z');
  assert.equal(readingLabel(lsReading(reading(now, 28, 0), now)), 'LS 15:32'); // ora del PUNTO di LS (14:32Z), non della lettura
  assert.equal(readingLabel(lsReading(reading(now, 5), now)), 'LS 15:53');
  assert.equal(readingLabel(lsReading(reading(now, 110, 2), now)), 'LS 14:08'); // in grigio: stessa forma, l'ora dice l'età
  assert.equal(readingLabel(lsReading(reading(now, 5, 40), now)), 'LS 15:15'); // prezzo fermo
  const sat = at('2026-12-05T13:00:00Z');
  assert.equal(readingLabel(lsReading({ at: at('2026-12-04T20:40:00Z'), value: { price: 10, changePct: 0, marketTime: at('2026-12-04T21:38:00Z') / 1000 } }, sat)), 'letto prima della chiusura alle 21:40');
  assert.equal(readingLabel(lsReading(REAL.boozAllen, sat)), 'chiusura LS ven 04/12');
  assert.equal(readingLabel(lsReading(null, sat)), 'in attesa');
  assert.equal(readingLabel(lsReading(REAL.oldPoint, sat)), 'in attesa');
  assert.equal(readingLabel(noLsReading(sat)), 'non letto su LS');
  assert.deepEqual([noLsReading(sat).state, noLsReading(sat).why, noLsReading(sat).price, noLsReading(sat).changePct, noLsReading(sat).day], ['wait', 'nols', null, null, '2026-12-04']);
  // motivo breve dell'attesa
  const why = (e, t) => waitReason(lsReading(e, t));
  assert.equal(why(null, sat), 'nessuna lettura');
  assert.equal(why(reading(now, 181), now), 'lettura vecchia');
  assert.equal(why(withKind(REAL.oldPoint, 'hist'), at('2026-12-04T12:00:00Z')), 'nessun prezzo LS della seduta');
  assert.equal(why(reading(now, -5), now), 'orologio');
  assert.equal(why(reading(now, 5, 2, { flag: 'ref' }), now), 'controllo LS');
  assert.equal(why({ at: at('2026-12-05T09:01:00Z'), value: { price: 10, changePct: 0, marketTime: at('2026-12-04T22:59:00Z') / 1000 } }, sat), 'letto dopo la chiusura');
  assert.equal(why({ at: at('2026-12-04T22:30:00Z'), value: { price: 10, changePct: 0, marketTime: at('2026-12-04T22:00:00Z') / 1000, kind: 'close' } }, sat), 'chiusura in arrivo');
  assert.equal(waitReason(noLsReading(sat)), '');
  assert.equal(waitReason(lsReading(reading(now, 5), now)), '');
  // frasi per notifiche e schede
  assert.equal(readingText(lsReading(reading(at('2026-12-07T13:34:00Z'), 2), at('2026-12-07T13:34:00Z'))), 'Prezzo LS letto il 07/12 alle 14:32');
  assert.equal(readingText(lsReading(REAL.boozAllen, sat)), 'Chiusura LS di venerdì 04/12');
  assert.equal(readingText(lsReading(REAL.leonardo, sat)), 'Prezzo LS letto prima della chiusura, il 04/12 alle 22:32');
  assert.equal(readingText(lsReading(null, sat)), 'In attesa di una lettura su LS Exchange');
  assert.equal(readingText(noLsReading(sat)), 'Non letto su LS Exchange');
});

test('etichette: ultimo prezzo LS noto nella casella in attesa, con giorno e ora del punto', () => {
  // Leonardo: letta venerdì alle 21:32:07Z sul punto delle 22:24 locali; lunedì a borsa aperta è in attesa
  const mon = lsReading(REAL.leonardo, at('2026-12-07T10:00:00Z'));
  assert.deepEqual([mon.state, mon.why, mon.last], ['wait', 'old', { price: 55.405, at: at('2026-12-04T21:24:00Z') }]);
  assert.equal(lastLabel(mon), 'LS 55,41 € · ven 22:24');
  // oltre 6 giorni il giorno della settimana non basta: data
  assert.equal(lastLabel(lsReading(REAL.leonardo, at('2026-12-14T10:00:00Z'))), 'LS 55,41 € · 04/12 22:24');
  // tipo «hist»: l'orario dello storico è UTC vero (06:53Z = 07:53 in Italia)
  assert.equal(lastLabel(lsReading(withKind(REAL.oldPoint, 'hist'), at('2026-12-04T12:00:00Z'))), 'LS 4,873 € · 23/11 07:53');
  // nessuna lettura, lettura valida, strumento non su LS: niente
  assert.equal(lastLabel(lsReading(null, at('2026-12-04T12:00:00Z'))), '');
  assert.equal(lastLabel(lsReading(REAL.boozAllen, at('2026-12-05T13:00:00Z'))), '');
  assert.equal(lastLabel(noLsReading()), '');
  // orologio sbagliato: il punto «nel futuro» non si usa come ora
  const now = at('2026-12-04T15:00:00Z');
  assert.equal(lastLabel(lsReading(reading(now, 5, -30), now)), 'LS 10,00 € · ven 15:55');
});

test('etichette: prezzi, ore e giorni in italiano', () => {
  assert.deepEqual([55.4, 55.405, 4.873, 5.0764, 12, 1234.5, 0.5, 0.05, 0.0042].map(lsMoney), ['55,40 €', '55,41 €', '4,873 €', '5,076 €', '12,00 €', '1.234,50 €', '0,50 €', '0,05 €', '0,0042 €']);
  assert.deepEqual([NaN, null, undefined, '12', Infinity].map(lsMoney), ['–', '–', '–', '–', '–']);
  assert.equal(lsClock(at('2026-12-04T21:45:00Z')), '22:45');
  assert.equal(lsClock(at('2026-07-01T09:53:00Z')), '11:53');
  assert.equal(lsDayLabel(at('2026-12-04T21:45:00Z')), 'ven 04/12');
  assert.equal(lsDayLabel(at('2026-12-04T23:30:00Z')), 'sab 05/12'); // 00:30 di sabato in Italia
  assert.equal(sessionDayLabel('2026-12-04'), 'ven 04/12');
  assert.equal(sessionDayLabel('2026-12-07', true), 'lunedì 07/12');
  assert.deepEqual([lsClock(NaN), lsDayLabel(undefined), sessionDayLabel('boh'), sessionDayLabel(null)], ['–', '–', '–', '–']);
});

test('etichette: mai «NaN», «undefined» o «Invalid» a schermo, qualunque dato arrivi', () => {
  const now = at('2026-12-04T15:00:00Z');
  const odd = [
    null, undefined, {}, 'x', 7, { state: 'live' }, { state: 'grey' }, { state: 'grey', why: 'preclose' }, { state: 'close' }, { state: 'close', day: 'boh' }, { state: 'wait' }, { state: 'wait', why: 'boh' },
    { state: 'live', pointAt: NaN, readAt: NaN }, { state: 'wait', last: { price: NaN, at: NaN } }, { state: 'wait', last: { price: 10, at: 1e300 } }, { state: 'wait', last: { price: 10 }, now: NaN },
    lsReading({ at: now, value: { price: 10, changePct: 'x', marketTime: 'y' } }, now), lsReading({ at: now, value: { price: 10, marketTime: 1e300, kind: 'hist' } }, now), lsReading(reading(now, 5), 1e300), lsReading(reading(now, 5), -1e300),
  ];
  for (const r of odd) {
    for (const s of [readingLabel(r), waitReason(r), lastLabel(r), readingText(r)]) {
      assert.equal(typeof s, 'string');
      assert.ok(!/NaN|undefined|null|Invalid|\[object/.test(s), `${JSON.stringify(r)} → ${s}`);
    }
  }
  assert.equal(readingLabel({ state: 'live' }), 'in attesa');
  assert.equal(readingLabel({ state: 'close', day: 'boh' }), 'in attesa');
  assert.equal(readingText({ state: 'close', day: 'boh' }), 'In attesa di una lettura su LS Exchange');
});

test('la regola non dipende dal fuso orario del dispositivo', () => {
  const url = pathToFileURL(path.resolve('public/js/lsfresh.js')).href;
  const code = `
    const F = await import(${JSON.stringify(url)});
    const at = (s) => Date.parse(s);
    const e = { at: 1796420836332, value: { price: 156.44, changePct: -0.0247, marketTime: 1796424300 } };
    const out = ['2026-12-04T21:50:00Z', '2026-12-05T13:00:00Z', '2026-12-07T06:15:00Z', '2026-07-01T05:45:00Z', '2026-03-30T05:00:00Z', '2026-12-24T09:00:00Z'].map((s) => {
      const r = F.lsReading(e, at(s));
      return [F.lsSession(at(s)), r.state, r.why, r.pointAt, F.readingLabel(r), F.lastLabel(r), F.readingText(r)];
    });
    console.log(JSON.stringify({ hour: new Date(Date.UTC(2026, 0, 1, 12)).getHours(), out }));`;
  const run = (TZ) => {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, TZ }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const [utc, tokyo, newYork, rome] = ['UTC', 'Asia/Tokyo', 'America/New_York', 'Europe/Rome'].map(run);
  assert.notEqual(utc.hour, tokyo.hour); // il fuso del processo di prova è cambiato davvero
  assert.deepEqual(tokyo.out, utc.out);
  assert.deepEqual(newYork.out, utc.out);
  assert.deepEqual(rome.out, utc.out);
  assert.deepEqual(utc.out[0].slice(1), ['live', 'live', Date.parse('2026-12-04T21:45:00Z'), 'LS 22:45', '', 'Prezzo LS letto il 04/12 alle 22:47']);
});
