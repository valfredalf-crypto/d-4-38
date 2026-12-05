// Controllo permanente della regola LS: revisione del feed del PC (LS contro LS) e di live.json pubblicato.
// Solo funzioni pure su dati scritti qui: quotazioni e storici reali della memoria del PC (seduta di venerdì 4/12/2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import { auditFeed, auditLive, withFlags, TOL, MAX_EXAMPLES } from '../lib/controllo.js';
import { lsReading, lsSession, closeEntry, berlinWall } from '../lib/lsfresh.js';

const MIN = 60e3;
const at = (s) => Date.parse(s);
const sec = (s) => at(s) / 1000;
const q = (atMs, id, price, changePct, marketTime, extra = {}) => ({ at: atMs, value: { symbol: `LS:${id}`, currency: 'EUR', price, priceEur: price, changePct, marketTime, ...extra } });
const hist = (atMs, points) => ({ at: atMs, value: { dTs: points.map((p) => p[0]), dCl: points.map((p) => p[1]) } });
const SAT = at('2026-12-05T13:00:00Z');
const S = lsSession(SAT);
const THU = 1796256000; // giovedì 3/12 nello storico (giorno concluso, 00:00:00Z)

// Quotazioni reali (formato di prima, senza `kind`) e storici reali (ultimi punti)
const QUOTES = () => ({
  44606: q(1796420836332, 44606, 156.44, -0.024688279301745664, 1796424300), // Boeing, letta alle 21:47:16Z (prima della chiusura)
  883065: q(1796426504339, 883065, 94.21, 0.03927192498621057, 1796425200), // Booz Allen, letta alle 23:21:44Z (dopo la chiusura)
  43676: q(1796421768383, 43676, 177.275, 0.0042486899872540285, 1796425080), // letta alle 22:02:48Z (dopo la chiusura)
  983902: q(1796421752151, 983902, 8.293, -0.008370202080593137, 1796425080), // letta alle 22:02:32Z (dopo la chiusura)
  43136: q(1796417192979, 43136, 39.2675, 0.0024891498595862593, 1796420700), // letta alle 20:46:32Z, storico raccolto 2 minuti dopo
  1771502: q(1796385371340, 1771502, 4.873, -0.8039034205231388, 1795416780), // punto del 23/11: in attesa
});
const HISTS = () => ({
  44606: hist(1796426577716, [[1796169600, 159.54], [THU, 160.4], [1796421601, 155.67]]), // raccolto venerdì alle 23:22Z
  883065: hist(1796416464344, [[1796169600, 81.26], [THU, 90.65], [1796416333, 94.75]]), // raccolto venerdì alle 20:34Z, a borsa aperta
  43676: hist(1796446959159, [[1796169600, 176.5], [THU, 176.525], [1796421570, 177.375]]), // raccolto sabato alle 05:02Z
  983902: hist(1796436161251, [[1796169600, 8.4055], [THU, 8.363], [1796421494, 8.293]]), // raccolto sabato alle 02:02Z
  43136: hist(1796417305068, [[1796169600, 39.375], [THU, 39.17], [1796417295, 39.2675]]), // raccolto venerdì alle 20:48:25Z
  1771502: hist(1796384478645, [[1795219200, 24.85], [1795305600, 24.85], [1795416780, 4.873]]),
});

test('controllo del feed: voci reali coerenti → nessun marchio, conteggi esatti', () => {
  const a = auditFeed(QUOTES(), HISTS(), SAT);
  assert.deepEqual(a.session, { day: '2026-12-04', open: false, doubt: false });
  assert.deepEqual([a.at, a.checked, a.legacy, a.invalid, a.future], [SAT, 6, 6, 0, 0]);
  assert.deepEqual(a.states, { live: 0, grey: 2, close: 3, wait: 1 });
  assert.deepEqual(a.waitWhy, { nopoint: 1 });
  // riferimento: 5 confronti (tutte le voci con un numero), scarto massimo sotto lo 0,001%
  assert.deepEqual([a.refChecked, a.refBad], [5, 0]);
  assert.ok(a.refMax < 1e-5);
  // due serie: solo la coppia raccolta entro 10 minuti
  assert.deepEqual([a.pairChecked, a.pairBad, a.pairMax], [1, 0, 0]);
  // chiusura dallo storico contro lettura dopo la chiusura: 2 confronti (Booz Allen ha lo storico raccolto prima della chiusura)
  assert.deepEqual([a.closeChecked, a.closeBad, a.closeMax], [2, 0, 0.000564]);
  assert.deepEqual([a.flagged, a.flaggedCount, a.examples], [{}, 0, []]);
  // stessi risultati con Map e con una funzione per gli storici; gli ingressi non vengono modificati
  const quotes = QUOTES();
  const copy = JSON.stringify(quotes);
  const b = auditFeed(new Map(Object.entries(quotes)), new Map(Object.entries(HISTS())), SAT);
  const c = auditFeed(quotes, (id) => HISTS()[id], SAT);
  assert.deepEqual(b, a);
  assert.deepEqual(c, a);
  assert.equal(JSON.stringify(quotes), copy);
});

test('controllo del feed: riferimento della variazione lontano dalla chiusura precedente dello storico → marchio «ref»', () => {
  assert.equal(TOL.ref, 0.005);
  const quotes = QUOTES();
  // Boeing con una variazione il cui riferimento sarebbe 162,004 invece di 160,40 (1% in più)
  quotes[44606].value.changePct = 156.44 / (160.4 * 1.01) - 1;
  const a = auditFeed(quotes, HISTS(), SAT);
  assert.deepEqual([a.refChecked, a.refBad, a.flagged, a.flaggedCount], [5, 1, { 44606: 'ref' }, 1]);
  assert.deepEqual(a.examples, [{ id: '44606', why: 'ref', price: 156.44, changePct: -0.034345, implied: 162.004, hist: 160.4, diff: 0.01 }]);
  assert.equal(a.refMax, 0.01);
  // entro la tolleranza (0,4%): nessun marchio; appena oltre (0,6%): marchio
  quotes[44606].value.changePct = 156.44 / (160.4 * 1.004) - 1;
  assert.equal(auditFeed(quotes, HISTS(), SAT).flaggedCount, 0);
  quotes[44606].value.changePct = 156.44 / (160.4 * 1.006) - 1;
  assert.equal(auditFeed(quotes, HISTS(), SAT).flagged[44606], 'ref');
});

test('controllo del feed: storico raccolto prima della chiusura precedente → non confrontabile, nessun marchio', () => {
  const quotes = QUOTES();
  quotes[44606].value.changePct = 156.44 / (160.4 * 1.01) - 1; // sarebbe un marchio, se lo storico fosse confrontabile
  const thuClose = at('2026-12-03T22:00:00Z');
  const withHistAt = (ms) => ({ ...HISTS(), 44606: hist(ms, [[1796169600, 159.54], [sec('2026-12-03T20:59:30Z'), 161.9]]) });
  for (const ms of [at('2026-12-03T21:00:00Z'), thuClose + 59 * MIN]) {
    const a = auditFeed(quotes, withHistAt(ms), SAT);
    assert.deepEqual([a.refChecked, a.refBad, a.flaggedCount], [4, 0, 0]);
  }
  // raccolto 60 minuti dopo la chiusura di giovedì: confrontabile
  const ok = auditFeed(quotes, { ...HISTS(), 44606: hist(thuClose + 60 * MIN, [[1796169600, 159.54], [sec('2026-12-03T22:00:05Z'), 160.4]]) }, SAT);
  assert.deepEqual([ok.refChecked, ok.refBad, ok.flagged], [5, 1, { 44606: 'ref' }]);
  // senza storico, senza il giorno precedente nello storico, senza variazione: niente da confrontare
  const noHist = HISTS();
  delete noHist[44606];
  assert.equal(auditFeed(quotes, noHist, SAT).refChecked, 4);
  assert.equal(auditFeed(quotes, { ...HISTS(), 44606: hist(1796426577716, [[1796169600, 159.54], [1796421601, 155.67]]) }, SAT).refChecked, 4);
  quotes[44606].value.changePct = null;
  assert.deepEqual([auditFeed(quotes, HISTS(), SAT).refChecked, auditFeed(quotes, HISTS(), SAT).flaggedCount], [4, 0]);
});

test('controllo del feed: quotazione e storico dello stesso giorno letti a pochi minuti, lontani tra loro → marchio «pair»', () => {
  assert.deepEqual([TOL.pair, TOL.pairWindowMin], [0.01, 10]);
  const far = (ms, v) => ({ ...HISTS(), 43136: hist(ms, [[1796169600, 39.375], [THU, 39.17], [1796417295, v]]) });
  const a = auditFeed(QUOTES(), far(1796417305068, 39.2675 / 1.02), SAT); // storico più basso del 2%
  assert.deepEqual([a.pairChecked, a.pairBad, a.pairMax, a.flagged, a.flaggedCount], [1, 1, 0.02, { 43136: 'pair' }, 1]);
  assert.deepEqual(a.examples.map((x) => [x.id, x.why, x.price, x.diff]), [['43136', 'pair', 39.2675, 0.02]]);
  // entro l'1%: nessun marchio
  assert.equal(auditFeed(QUOTES(), far(1796417305068, 39.2675 / 1.009), SAT).flaggedCount, 0);
  // stesso scarto ma storico raccolto 11 minuti dopo la lettura: i prezzi possono essersi mossi, nessun confronto
  const b = auditFeed(QUOTES(), far(1796417192979 + 11 * MIN, 39.2675 / 1.02), SAT);
  assert.deepEqual([b.pairChecked, b.pairBad, b.flaggedCount], [0, 0, 0]);
  assert.equal(auditFeed(QUOTES(), far(1796417192979 + 10 * MIN, 39.2675 / 1.02), SAT).pairBad, 1);
  assert.equal(auditFeed(QUOTES(), far(1796417192979 - 10 * MIN, 39.2675 / 1.02), SAT).pairBad, 1);
});

test('controllo del feed: chiusura dallo storico e lettura dopo la chiusura lontane tra loro → marchio «close»', () => {
  assert.equal(TOL.close, 0.002);
  // lettura dopo la chiusura pubblicata; storico con la chiusura più alta dello 0,3%
  const high = { ...HISTS(), 43676: hist(1796446959159, [[1796169600, 176.5], [THU, 176.525], [1796421570, 177.275 * 1.003]]) };
  const a = auditFeed(QUOTES(), high, SAT);
  assert.deepEqual([a.closeChecked, a.closeBad, a.closeMax, a.flagged, a.flaggedCount], [2, 1, 0.002991, { 43676: 'close' }, 1]);
  assert.deepEqual(a.examples.map((x) => [x.id, x.why, x.read, x.diff]), [['43676', 'close', 177.275, 0.002991]]);
  // stesso prezzo ma variazione diversa di oltre 0,2 punti (riferimento dello storico spostato dello 0,3%): marchio
  const ref = { ...HISTS(), 983902: hist(1796436161251, [[1796169600, 8.4055], [THU, 8.363 * 1.003], [1796421494, 8.293]]) };
  const b = auditFeed(QUOTES(), ref, SAT);
  assert.deepEqual([b.closeBad, b.refBad, b.flagged], [1, 0, { 983902: 'close' }]);
  // si pubblica la chiusura ricavata dallo storico: il confronto usa la lettura grezza del PC passata a parte
  const derived = { 43676: closeEntry(HISTS()[43676], S) };
  const reads = { 43676: QUOTES()[43676] };
  const c = auditFeed(derived, HISTS(), SAT, reads);
  assert.deepEqual([c.checked, c.states.close, c.legacy, c.refChecked, c.closeChecked, c.closeBad, c.closeMax, c.flaggedCount], [1, 1, 0, 0, 1, 0, 0.000564, 0]);
  const d = auditFeed({ 43676: closeEntry(high[43676], S) }, high, SAT, reads);
  assert.deepEqual([d.closeChecked, d.closeBad, d.flagged], [1, 1, { 43676: 'close' }]);
  // senza la lettura dopo la chiusura (o con una lettura fatta prima) non c'è confronto
  assert.equal(auditFeed(derived, HISTS(), SAT).closeChecked, 0);
  assert.equal(auditFeed(derived, HISTS(), SAT, { 43676: QUOTES()[44606] }).closeChecked, 0);
});

test('controllo del feed: voci non valide o nel futuro marcate, voci in attesa contate e non confrontate, esempi al massimo 10', () => {
  const quotes = {
    ...QUOTES(),
    1: q(SAT - 5 * MIN, 1, 0, 0.01, 1796424300), // prezzo zero
    2: q(SAT - 5 * MIN, 2, 10, 0.01, 1796424300, { kind: 'boh' }), // tipo sconosciuto
    3: { at: 'ieri', value: { price: 10 } },
    4: null,
    5: q(SAT + 10 * MIN, 5, 10, 0.01, 1796424300), // letta «tra 10 minuti»
  };
  const a = auditFeed(quotes, HISTS(), SAT);
  assert.deepEqual([a.checked, a.invalid, a.future, a.flaggedCount], [11, 4, 1, 5]);
  assert.deepEqual(a.flagged, { 1: 'bad', 2: 'bad', 3: 'bad', 4: 'bad', 5: 'clock' });
  assert.deepEqual(a.states, { live: 0, grey: 2, close: 3, wait: 6 });
  assert.deepEqual(a.waitWhy, { nopoint: 1, clock: 1 });
  assert.equal(a.states.live + a.states.grey + a.states.close + a.states.wait, a.checked);
  // 25 voci non valide: 25 marchi, 10 esempi
  const many = Object.fromEntries(Array.from({ length: 25 }, (_, k) => [100 + k, q(SAT, 100 + k, -1, 0, 0)]));
  const b = auditFeed(many, {}, SAT);
  assert.deepEqual([b.checked, b.invalid, b.flaggedCount, Object.keys(b.flagged).length, b.examples.length, MAX_EXAMPLES], [25, 25, 25, 25, 10, 10]);
  // nessuna voce
  assert.deepEqual([auditFeed({}, {}, SAT).checked, auditFeed(null, null, SAT).checked, auditFeed(undefined, undefined, SAT).flaggedCount], [0, 0, 0]);
});

test('controllo del feed: borsa aperta, giorni dubbi, marchio di un giro precedente', () => {
  // venerdì alle 21:50Z: Boeing letta 3 minuti prima è un numero pieno e il suo riferimento si confronta
  const open = auditFeed({ 44606: QUOTES()[44606] }, HISTS(), at('2026-12-04T21:50:00Z'));
  assert.deepEqual([open.session.open, open.states.live, open.refChecked, open.refBad, open.closeChecked], [true, 1, 1, 0, 0]);
  // lunedì 7/12 a borsa aperta: le voci di venerdì sono in attesa, nessun confronto
  const mon = auditFeed(QUOTES(), HISTS(), at('2026-12-07T10:00:00Z'));
  assert.deepEqual([mon.states.wait, mon.waitWhy, mon.refChecked, mon.pairChecked, mon.closeChecked], [6, { old: 6 }, 0, 0, 0]);
  // lunedì: il riferimento di una lettura di lunedì si confronta con la chiusura di venerdì (i punti del fine settimana non contano)
  const now = at('2026-12-07T10:00:00Z');
  const monRead = { 7: { at: now - 5 * MIN, value: { price: 104.04, changePct: 0.02, marketTime: berlinWall(now - 7 * MIN) / 1000, kind: 'intraday' } } };
  const monHist = { 7: hist(at('2026-12-07T08:00:00Z'), [[sec('2026-12-03T00:00:00Z'), 100], [sec('2026-12-04T00:00:00Z'), 102], [sec('2026-12-05T00:00:00Z'), 102.5], [sec('2026-12-06T00:00:00Z'), 103], [sec('2026-12-07T07:59:00Z'), 104]]) };
  assert.deepEqual([auditFeed(monRead, monHist, now).refChecked, auditFeed(monRead, monHist, now).refBad, auditFeed(monRead, monHist, now).legacy], [1, 0, 0]);
  monRead[7].value.changePct = 104.04 / 103 - 1; // riferimento = punto indicativo di domenica: non è la chiusura di venerdì
  assert.deepEqual(auditFeed(monRead, monHist, now).flagged, { 7: 'ref' });
  // giorno dubbio (24/12): tutto in attesa, nessun confronto
  const eve = at('2026-12-24T09:00:00Z');
  const e = { 9: { at: eve - 5 * MIN, value: { price: 10, changePct: 0.5, marketTime: berlinWall(eve - 7 * MIN) / 1000, kind: 'intraday' } } };
  const x = auditFeed(e, { 9: hist(eve - 60 * MIN, [[sec('2026-12-23T00:00:00Z'), 10]]) }, eve);
  assert.deepEqual([x.session.doubt, x.states.wait, x.waitWhy, x.refChecked, x.flaggedCount], [true, 1, { festa: 1 }, 0, 0]);
  // una voce che porta il marchio di un giro precedente viene rigiudicata da capo
  const flagged = QUOTES();
  flagged[44606].value.flag = 'ref';
  assert.equal(lsReading(flagged[44606], SAT).why, 'flag');
  const again = auditFeed(flagged, HISTS(), SAT);
  assert.deepEqual([again.states.grey, again.refChecked, again.flaggedCount], [2, 5, 0]);
});

test('marchio sulle voci: mai uno scarto silenzioso, la voce resta nel feed e la regola la mette in attesa', () => {
  const quotes = QUOTES();
  quotes[983902].value.flag = 'pair'; // marchio di un giro precedente, ora non più segnato
  const copy = JSON.stringify(quotes);
  const out = withFlags(quotes, { 44606: 'ref' });
  assert.equal(JSON.stringify(quotes), copy); // l'ingresso non cambia
  assert.deepEqual(Object.keys(out), Object.keys(quotes));
  assert.equal(out[44606].value.flag, 'ref');
  assert.deepEqual([out[44606].at, out[44606].value.price], [quotes[44606].at, 156.44]);
  assert.ok(!('flag' in out[983902].value));
  assert.equal(out[883065], quotes[883065]); // le altre voci sono le stesse
  const r = lsReading(out[44606], SAT);
  assert.deepEqual([r.state, r.why, r.flag, r.price, r.changePct, r.last.price], ['wait', 'flag', 'ref', null, null, 156.44]);
  assert.equal(lsReading(out[983902], SAT).state, 'close');
  assert.deepEqual(withFlags({}, { 1: 'ref' }), {});
  assert.deepEqual(Object.keys(withFlags(new Map([['5', quotes[44606]]]), { 5: 'close' })), ['5']);
});

// --- live.json pubblicato
const GEN = at('2026-12-04T15:00:00Z'); // borsa aperta
const NOW = GEN + 3 * MIN;
const lsq = (readAt, price, changePct, extra = {}) => ({ priceEur: price, changePct, price, currency: 'EUR', src: 'ls', at: readAt, mt: berlinWall(readAt - 2 * MIN) / 1000, kind: 'intraday', ...extra });
const live = (quotes, extra = {}) => ({ generatedAt: new Date(GEN).toISOString(), quotes, ...extra });

test('revisione di live.json: formato di prima (senza fonte) non verificabile, contato e mai violazione', () => {
  const a = auditLive(live({ 'RR.L': { priceEur: 16.869, changePct: -0.0126, price: 1406.2, currency: 'GBp' }, 'LS:883065': { priceEur: 95.0693, changePct: 0.0491, price: 102.96, currency: 'USD' }, 'BTC-EUR': { priceEur: 40003.11, changePct: -0.0461, price: 40003.11, currency: 'EUR' }, X: { priceEur: 6.57, changePct: null, price: 6.57, currency: 'EUR' } }), {}, NOW);
  assert.deepEqual([a.checked, a.legacy, a.waiting, a.crypto, a.valid, a.violations, a.flagged, a.examples], [4, 3, 1, 0, 0, 0, {}, []]);
  assert.deepEqual([a.at, a.generatedAt, a.clock], [NOW, '2026-12-04T15:00:00.000Z', false]);
  // con l'elenco delle crypto il Bitcoin è esente
  assert.deepEqual([auditLive(live({ 'BTC-EUR': { priceEur: 40003.11, changePct: -0.0461 } }), {}, NOW, { crypto: new Set(['BTC-EUR']) }).crypto, auditLive(live({ 'BTC-EUR': { priceEur: 40003.11, changePct: -0.0461 } }), {}, NOW, { crypto: ['BTC-EUR'] }).legacy], [1, 0]);
});

test('revisione di live.json: variazione di oggi pubblicata solo se è una lettura LS valida all’istante del timbro', () => {
  const pcRead = { at: GEN - 5 * MIN, value: { price: 12.34561, priceEur: 12.34561, changePct: 0.012345678, marketTime: berlinWall(GEN - 7 * MIN) / 1000, kind: 'intraday' } };
  const quotes = {
    OK: lsq(GEN - 5 * MIN, 12.3456, 0.0123), // stessa lettura del PC, uguale a 4 decimali
    'LS:77': lsq(GEN - 5 * MIN, 12.3456, 0.0123), // id LS dal simbolo
    ALT: { priceEur: 16.869, changePct: -0.0126, price: 1406.2, currency: 'GBp', src: 'alt' }, // Rolls-Royce: variazione di un'altra borsa (LS: −2,70%)
    BOOZ: { priceEur: 95.0693, changePct: 0.0491, price: 102.96, currency: 'USD', src: 'alt' }, // Booz Allen: 4,91% pubblicato, 3,93% su LS
    LSC: { priceEur: 55.745, changePct: 0.004, price: 55.745, currency: 'EUR', src: 'lsc', at: GEN - 20 * 3600e3 }, // ultima chiusura in cache: la variazione non deve esserci
    OLD: lsq(GEN - 40 * MIN, 10, 0.02), // letta 40 minuti prima del timbro: in grigio, non valida
    HIST: lsq(GEN - 5 * MIN, 4.873, -0.8039, { kind: 'hist', mt: 1795416780 }), // il −80,39% con il punto del 23/11
    NOSTAMP: { priceEur: 10, changePct: 0.01, price: 10, currency: 'EUR', src: 'ls' }, // fonte LS senza ora della lettura
    DIFF: lsq(GEN - 5 * MIN, 12.40, 0.0123), // stessa lettura, prezzo diverso
    DIFFC: lsq(GEN - 5 * MIN, 12.3456, 0.0125), // stessa lettura, variazione diversa
    OLDER: lsq(GEN - 9 * MIN, 12.30, 0.0101), // il PC ha già riletto
    UNK: lsq(GEN - 5 * MIN, 20, 0.01), // lettura che il PC non ha
    NEWER: lsq(GEN - 1 * MIN, 12.35, 0.0124), // più recente di quella del PC
    WAIT: { priceEur: 55.745, changePct: null, dayHint: 0.031, price: 55.745, currency: 'EUR', src: 'lsc', at: GEN - 20 * 3600e3 }, // in attesa: giusto così
    ALTW: { priceEur: 201.5, changePct: null, dayHint: -0.01, price: 215, currency: 'USD', src: 'alt' },
    'BTC-EUR': { priceEur: 40003.11, changePct: -0.0461, price: 40003.11, currency: 'EUR', src: 'crypto' },
    vuota: null,
  };
  const ids = { OK: 1, DIFF: 2, DIFFC: 3, OLDER: 4, NEWER: 5 };
  const local = { 1: pcRead, 2: pcRead, 3: pcRead, 4: pcRead, 5: pcRead, 77: pcRead };
  const a = auditLive(live(quotes), local, NOW, { ids });
  assert.deepEqual([a.checked, a.crypto, a.legacy, a.waiting, a.valid], [16, 1, 0, 2, 7]);
  assert.deepEqual([a.same, a.older, a.unknown], [2, 1, 2]);
  assert.deepEqual(a.byWhy, { src: 3, stamp: 1, stale: 2, diff: 2 });
  assert.equal(a.violations, 8);
  assert.deepEqual(a.flagged, { ALT: 'src', BOOZ: 'src', LSC: 'src', OLD: 'stale', HIST: 'stale', NOSTAMP: 'stamp', DIFF: 'diff', DIFFC: 'diff' });
  assert.equal(a.checked, a.crypto + a.legacy + a.waiting + a.byWhy.src + a.byWhy.stamp + a.byWhy.stale + a.valid);
  assert.equal(a.valid, a.same + a.older + a.unknown + a.byWhy.diff);
  assert.equal(a.examples.length, 8);
  assert.deepEqual(a.examples.find((x) => x.symbol === 'OLD'), { symbol: 'OLD', why: 'stale', state: 'grey', reason: 'aged', readAt: GEN - 40 * MIN });
  assert.deepEqual(a.examples.find((x) => x.symbol === 'HIST').reason, 'nopoint');
  assert.deepEqual(a.examples.find((x) => x.symbol === 'DIFF'), { symbol: 'DIFF', why: 'diff', published: { priceEur: 12.40, changePct: 0.0123 }, pc: { priceEur: 12.34561, changePct: 0.012345678 } });
  // stessi conteggi con Map
  const b = auditLive(live(quotes), new Map(Object.entries(local)), NOW, { ids: new Map(Object.entries(ids)) });
  assert.deepEqual(b, a);
});

test('revisione di live.json: limiti di tempo riferiti all’istante del timbro, non a quando gira la revisione', () => {
  const one = (ago, now = NOW, extra = {}) => auditLive(live({ A: lsq(GEN - ago * MIN, 10, 0.01) }, extra), {}, now);
  assert.deepEqual([one(29).valid, one(30).valid, one(31).valid, one(31).byWhy.stale], [1, 1, 0, 1]);
  // la revisione gira 2 ore dopo: la lettura era valida quando è stata pubblicata
  assert.deepEqual([one(10, GEN + 120 * MIN).valid, one(10, GEN + 120 * MIN).violations], [1, 0]);
  // timbro (stampedAt) diverso dall'ora di pubblicazione: vale il timbro
  const late = { generatedAt: new Date(GEN + 20 * MIN).toISOString(), quotes: { A: lsq(GEN - 15 * MIN, 10, 0.01) } };
  assert.equal(auditLive(late, {}, GEN + 25 * MIN).byWhy.stale, 1);
  assert.equal(auditLive({ ...late, stampedAt: new Date(GEN).toISOString() }, {}, GEN + 25 * MIN).valid, 1);
  // dati pubblicati «nel futuro» rispetto all'orologio del PC
  assert.equal(auditLive(live({}), {}, GEN - 5 * MIN).clock, true);
  assert.equal(auditLive(live({}), {}, GEN - 2 * MIN).clock, false);
  // senza data di pubblicazione non si può giudicare
  assert.deepEqual([auditLive({ quotes: { A: lsq(GEN, 10, 0.01) } }, {}, NOW).error, auditLive(null, {}, NOW).error, auditLive({ generatedAt: 'boh' }, {}, NOW).checked], ['generatedAt', 'generatedAt', 0]);
});

test('revisione di live.json a borsa chiusa: vale la chiusura, non la lettura fatta prima della chiusura (casi reali)', () => {
  const gen = at('2026-12-05T12:14:15.724Z'); // sabato
  const sat = { generatedAt: new Date(gen).toISOString(), quotes: {
    // Booking: +1,01% letto alle 21:28:50Z; la chiusura di LS è +1,72%
    'PCE1.DE': { priceEur: 137.925, changePct: 0.0101, price: 137.925, currency: 'EUR', src: 'ls', at: 1796419730657, mt: 1796422920, kind: 'intraday' },
    // la stessa, pubblicata come chiusura ricavata dallo storico raccolto sabato alle 11:02Z
    'PCE1.OK': { priceEur: 138.9, changePct: 0.0172, price: 138.9, currency: 'EUR', src: 'ls', at: 1796468575909, mt: sec('2026-12-04T22:00:00Z'), kind: 'close' },
    // Booz Allen letta alle 23:21:44Z, dopo la chiusura
    'LS:883065': { priceEur: 94.21, changePct: 0.0393, price: 94.21, currency: 'EUR', src: 'ls', at: 1796426504339, mt: 1796425200, kind: 'intraday' },
    // chiusura «ricostruita» di prima, senza tipo, salvata sabato alle 11:55Z
    LEGACY: { priceEur: 10, changePct: 0.01, price: 10, currency: 'EUR', src: 'ls', at: at('2026-12-05T11:55:00Z'), mt: sec('2026-12-04T22:00:00Z') },
  } };
  const local = { 883065: q(1796426504339, 883065, 94.21, 0.03927192498621057, 1796425200) };
  const a = auditLive(sat, local, gen + 60e3);
  assert.deepEqual([a.checked, a.valid, a.same, a.unknown, a.violations, a.flagged], [4, 2, 1, 1, 2, { 'PCE1.DE': 'stale', LEGACY: 'stale' }]);
  assert.deepEqual(a.examples.map((x) => [x.symbol, x.state, x.reason]), [['PCE1.DE', 'grey', 'preclose'], ['LEGACY', 'wait', 'late']]);
});

test('revisione di live.json: esempi al massimo 10, tutte le violazioni contate', () => {
  const quotes = Object.fromEntries(Array.from({ length: 15 }, (_, k) => [`S${k}`, { priceEur: 10, changePct: 0.01, src: 'alt' }]));
  const a = auditLive(live(quotes), {}, NOW);
  assert.deepEqual([a.violations, a.byWhy.src, Object.keys(a.flagged).length, a.examples.length], [15, 15, 15, 10]);
});
