import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { realGain, sessionStart, nextSession, SIG_TYPE, buyCandidate, falling, reliable, stretch, rising, veryStrong, liveTrend, signalView, LIVE, surging, steady, dropping, declining, overpriced, whyOf, dataOf, DATA_LABELS, ranked, liveBoard, evaluateLive, liveMessages, noteNotified, notifiedBoard, NOTIFIED } from '../lib/signals.js';
import { generateVapidKeys, vapidHeader, encryptPayload, decryptPayload, sendPush } from '../lib/webpush.js';

const good = (o = {}) => ({ symbol: 'AAA', isin: 'US0000000001', name: 'Alfa', type: 'stock', leveraged: false, price: 110, avg90: 100, hW: 0.02, hW2: 0.04, hM: 0.12, hM3: 0.3, hY: 0.4, trend: 0.003, expected: 0.09, net: 0.2, expLoss: 0.1, real1: 0.02, real3: 0.05, real5: 0.1, balanced: 0.1, probLoss: 0.38, vol: 0.25, vol1: 0.24, ...o });

test('acquisto: servono rialzo forte, rendimento alto, probabilità e prezzo conveniente', () => {
  assert.equal(buyCandidate(good()), true);
  for (const o of [{ hM: 0.04 }, { hM3: 0.1 }, { hW: -0.01 }, { trend: 0 }, { expected: 0.05 }, { net: 0.05 }, { balanced: 0 }, { probLoss: 0.5 }, { price: 125 }, { avg90: null }, { leveraged: true }, { price: 0.4, avg90: 0.38 }, { type: 'crypto' }, { vol: 0.1 }, { vol1: null }]) assert.equal(buyCandidate(good(o)), false, JSON.stringify(o));
  assert.equal(reliable(good({ hW: 0.96, hM: 0.96, hY: 0.96 })), false); // storico spezzato: un solo salto
  // il rialzo deve vedersi adesso: oggi non in calo e almeno +2% nella settimana
  assert.equal(buyCandidate(good({ day: -0.001 })), false);
  assert.equal(buyCandidate(good({ day: 0 })), true);
  assert.equal(buyCandidate(good({ hW: 0.01 })), false);
  assert.equal(buyCandidate(good({ hM: 0.09 })), false);
  assert.equal(buyCandidate(good({ hM3: 0.2 })), false);
  assert.equal(Math.round(stretch(good()) * 100), 10);
  assert.equal(reliable(good({ vol: 0.5 })), false); // modello molto più volatile del reale: dato non affidabile
  // soglie per tipo: a un ETF basta un rialzo più contenuto e un rendimento atteso del 5%
  const etf = good({ type: 'etf', hW: 0.016, hM: 0.085, hM3: 0.16, expected: 0.055 });
  assert.equal(buyCandidate(etf), true);
  assert.equal(buyCandidate({ ...etf, type: 'stock' }), false);
  assert.equal(rising(etf) && !veryStrong(etf) && veryStrong(good()), true);
  assert.deepEqual(Object.keys(SIG_TYPE), ['stock', 'etf']);
});

test('vendita: calo a 1 settimana e 14 giorni con tendenza negativa, e −8% a 1 mese o −10% dal segnale', () => {
  const v = good({ hW: -0.03, hW2: -0.05, hM: -0.09, trend: -0.002 });
  assert.equal(falling(v), true);
  assert.equal(falling({ ...v, hM: -0.05 }), false);
  assert.equal(falling({ ...v, hM: -0.05, price: 89 }, 100), true); // −11% dal prezzo del segnale
  assert.equal(falling({ ...v, hW: 0.01 }), false);
  assert.equal(falling({ ...v, trend: 0.001 }), false);
  assert.equal(falling(null), false);
});

test('segnale del trend live e correzione del guadagno netto', () => {
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);
  const up = liveTrend(good());
  assert.equal(up.signal, 'buy');
  near(up.adj, 0.25 * 0.3); // un quarto del rialzo degli ultimi 3 mesi
  const down = liveTrend(good({ hW: -0.03, hW2: -0.05, hM: -0.09, hM3: -0.2, trend: -0.002 }));
  assert.equal(down.signal, 'sell');
  near(down.adj, 0.25 * -0.2);
  const pricey = liveTrend(good({ price: 140, hW: -0.01 })); // 40% sopra la media a 90 giorni, senza segnale d'acquisto
  assert.equal(pricey.signal, 'pricey');
  near(pricey.adj, -0.25 * 0.2);
  near(liveTrend(good({ hM3: 2 })).adj, 0.5 * 0.25); // mai oltre mezza volatilità
  assert.equal(liveTrend(good({ hW: -0.01 })), null); // nessun segnale
  assert.equal(liveTrend(good({ vol1: null })), null); // dati non affidabili
});

const now = Date.parse('2026-12-04T10:00:00Z');
const up = (o = {}) => good({ day: 0.04, mcap: 1e9, ...o });
const down = (o = {}) => up({ day: -0.07, hW: -0.03, hW2: -0.05, hM: -0.1, trend: -0.002, net: -0.1, ...o });

test('gruppi live: contano i movimenti di adesso, non le stime a 5 anni', () => {
  assert.equal(surging(up({ net: 0.1, probLoss: 0.45, expected: -0.1 })), true);
  for (const o of [{ day: 0.02 }, { day: null }, { hW: -0.01 }, { hM: -0.07 }, { trend: -0.001 }, { price: 0.5 }, { mcap: 1e8 }, { mcap: null }, { leveraged: true }, { hW: 0.96, hM: 0.96, hY: 0.96 }]) assert.equal(surging(up(o)), false, JSON.stringify(o));
  assert.equal(surging(up({ type: 'etf', day: 0.016, mcap: null })), true);
  assert.equal(steady(up({ day: 0, net: 0.1 })), true);
  for (const o of [{ day: -0.001 }, { hW: 0.01 }, { hM: 0.09 }, { hM3: 0.15 }, { hM3: 0.12, hM: 0.12 }, { trend: 0 }, { vol1: 0.7 }]) assert.equal(steady(up(o)), false, JSON.stringify(o));
  assert.equal(dropping(up({ day: -0.06, hW: -0.01 })), true); // crollo di oggi
  assert.equal(dropping(down({ day: -0.01 })), true); // calo stabile
  assert.equal(dropping(up({ day: -0.06 })), false); // oggi giù ma settimana positiva
  const turning = down({ day: -0.01, hM: 0.02 });
  assert.equal(declining(turning), true);
  assert.equal(declining({ ...turning, net: 0.1 }), false);
  assert.equal(declining(down()), false); // è già calo significativo
});

test('ordine per gruppo, una società una volta sola, quadro con i quattro gruppi', () => {
  const list = [up({ symbol: 'A', name: 'A', day: 0.09 }), up({ symbol: 'B', name: 'B', real5: 0.3 }), up({ symbol: 'C', name: 'B (CDR)', real5: 0.25 }), down({ symbol: 'D', name: 'D', type: 'etf' })];
  assert.deepEqual(ranked(list, 'surge').stock.map((v) => v.symbol), ['B', 'A']); // prima chi ha il guadagno netto reale più alto
  const b = liveBoard(list);
  assert.deepEqual(Object.keys(b), ['surge', 'steady', 'fall', 'expected', 'pricey']);
  assert.deepEqual(b.fall.etf.map((v) => v.symbol), ['D']);
});

test('notifiche live: conferma, una volta al giorno, intervallo tra gruppi, osservati e vendita dei segnalati', () => {
  const a = up({ symbol: 'A', name: 'A', hM3: 0.15 });
  let r = evaluateLive([a], {}, { now });
  assert.equal(r.news.surge.length, 0);
  r = evaluateLive([a], r.state, { now: now + 3e5 });
  assert.deepEqual(r.news.surge.map((v) => v.symbol), ['A']);
  assert.equal(r.state.track.A.price, 110);
  const b = up({ symbol: 'B', name: 'B', hM3: 0.15, day: 0.09 });
  r = evaluateLive([a, b], r.state, { now: now + 36e4 });
  r = evaluateLive([a, b], r.state, { now: now + 42e4 });
  assert.equal(r.news.surge.length, 0); // B aspetta l'intervallo
  r = evaluateLive([a, b], r.state, { now: now + 3e5 + LIVE.cooldown });
  assert.deepEqual(r.news.surge.map((v) => v.symbol), ['B']); // A già detto oggi
  const fallen = down({ symbol: 'A', name: 'A', price: 97, net: 0.2 });
  r = evaluateLive([fallen], r.state, { now: now + 40e5 });
  r = evaluateLive([fallen], r.state, { now: now + 43e5 });
  assert.deepEqual(r.news.fall.map((v) => v.symbol), ['A']);
  assert.equal(r.sells.length, 0); // già nel gruppo delle vendite: niente doppione
  const many = Array.from({ length: 7 }, (_, k) => down({ symbol: `S${k}`, name: `S${k}`, day: -0.2 + k * 0.01 }));
  let w = evaluateLive(many, {}, { now, watchlist: ['S6'] });
  w = evaluateLive(many, w.state, { now: now + 3e5, watchlist: ['S6'] });
  assert.deepEqual(w.news.fall.map((v) => v.symbol), ['S6', 'S0', 'S1', 'S2', 'S3', 'S4', 'S5']); // tutti, l'osservato per primo
  const tracked = { track: { T: { at: now, price: 110, name: 'T', n: 1 } } };
  const t = evaluateLive([down({ symbol: 'T', name: 'T', mcap: null, price: 90 })], tracked, { now });
  assert.equal(t.sells.length, 1);
  assert.match(liveMessages(t.news, t.sells)[0].body, /dal segnale di acquisto/);
});

test('testi delle notifiche e lettura dei dati pubblicati', () => {
  const m = liveMessages({ surge: [up()], fall: [down({ type: 'etf' })] }, [], now);
  assert.deepEqual(m.map((x) => x.title), ['🚀 Da comprare (azione): Alfa', '🔴 Da vendere (ETF): Alfa']);
  // la scheda completa: ISIN, perché, tutti i dati
  assert.match(m[0].body, /^US0000000001\n🚀 Forte rialzo oggi: \+4,0%[^\n]*\n📈 Rialzo stabile e continuo[^\n]*\n✔ Prezzo conveniente: \+10% rispetto[^\n]*\nPrezzo attuale: 110,00 €\nOggi: \+4,0%\n[\s\S]*Probabilità di guadagno a 5 anni \(modello\): 62%\n[\s\S]*non una garanzia\.$/);
  assert.match(m[1].body, /^US0000000001\n🔴 Forte calo oggi: −7,0%/);
  assert.ok(Buffer.byteLength(JSON.stringify(m[0])) < 3000);
  const v = signalView({ symbol: 'X', isin: 'I', name: 'N', type: 'etf' }, { priceEur: 10, changePct: 0.02, perf: { w: 0.01, w2: 0.02, m: 0.1, m3: 0.3, y: 0.2, sl: 0.002, wm: 0.004, a90: 9 } }, { sim: { netMedian: 0.2 }, forward: { mcap: 5 } });
  assert.deepEqual([v.day, v.trend, v.avg90, v.mcap], [0.02, 0.003, 9, 5]);
  assert.equal(signalView({ symbol: 'X', name: 'N', type: 'etf' }, null, { error: 'x' }).net, null);
});

test('push: il telefono decifra ciò che viene spedito e la firma VAPID è valida', async () => {
  const phone = crypto.createECDH('prime256v1');
  phone.generateKeys();
  const auth = crypto.randomBytes(16).toString('base64url');
  const sub = { endpoint: 'https://push.example.test/abc', keys: { p256dh: phone.getPublicKey().toString('base64url'), auth } };
  const text = JSON.stringify({ title: '🟢 Da comprare: Alfa', body: 'città, più, €' });
  const body = encryptPayload(text, sub);
  assert.equal(body.readUInt32BE(16), 4096);
  assert.equal(body[20], 65);
  assert.equal(decryptPayload(body, { privateKey: phone.getPrivateKey().toString('base64url'), auth }), text);
  assert.throws(() => decryptPayload(body, { privateKey: phone.getPrivateKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') }));

  const keys = generateVapidKeys();
  const header = vapidHeader(sub.endpoint, keys, 'https://sito.example.test/', 1e12);
  const [, jwt, k] = header.match(/^vapid t=([^,]+), k=(.+)$/);
  assert.equal(k, keys.publicKey);
  const [h, p, sig] = jwt.split('.');
  const claims = JSON.parse(Buffer.from(p, 'base64url'));
  assert.deepEqual(claims, { aud: 'https://push.example.test', exp: 1e9 + 12 * 3600, sub: 'https://sito.example.test/' });
  const pub = Buffer.from(keys.publicKey, 'base64url');
  const key = crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') } });
  assert.equal(crypto.verify('sha256', Buffer.from(`${h}.${p}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')), true);

  let seen = null;
  const r = await sendPush(sub, { title: 'x' }, keys, { subject: 'https://sito.example.test/', fetchImpl: async (url, o) => ((seen = { url, o }), { ok: false, status: 410 }) });
  assert.deepEqual(r, { ok: false, status: 410, gone: true });
  assert.equal(seen.url, sub.endpoint);
  assert.equal(seen.o.headers['Content-Encoding'], 'aes128gcm');
  assert.equal(JSON.parse(decryptPayload(seen.o.body, { privateKey: phone.getPrivateKey().toString('base64url'), auth })).title, 'x');
  await assert.rejects(sendPush(sub, 'x'.repeat(3001), keys, { subject: 's', fetchImpl: async () => ({ ok: true, status: 201 }) }));
});


test('molti segnali: tutti contati, in più notifiche, i restanti rimandati all’app', () => {
  const list = Array.from({ length: 20 }, (_, k) => up({ symbol: `S${k}`, name: `Soc ${k}`, day: 0.2 - k * 0.005 }));
  const m = liveMessages({ surge: list }, [], now);
  assert.deepEqual(m.map((x) => x.title), [...list.slice(0, 12).map((v) => `🚀 Da comprare (azione): ${v.name}`), '🚀 Forte rialzo LIVE: altri 8 azioni']);
  assert.match(m[12].body, /^13\. Soc 12 /);
  const big = liveMessages({ fall: Array.from({ length: 30 }, (_, k) => down({ symbol: `F${k}`, name: `Fall ${k}` })) }, [], now);
  assert.equal(big.length, 13);
  assert.match(big[12].body, /^13\. Fall 12 .*e altri 10 in «Suggerimenti live»/);
  for (const x of m) assert.ok(Buffer.byteLength(JSON.stringify(x)) < 3000);
  assert.equal(liveBoard(list, 5).surge.count.stock, 20);
  assert.equal(liveMessages({ surge: list.map((v) => ({ ...v, type: 'etf', mcap: null })) }, [], now).length, 13);
});

test('si propone di comprare solo a prezzo conveniente; oltre il 20% sopra la media è «sconveniente»', () => {
  for (const o of [{ price: 121 }, { avg90: null }]) assert.deepEqual([surging(up(o)), steady(up({ hM3: 0.15, ...o }))], [false, false], JSON.stringify(o));
  assert.equal(surging(up({ price: 119 })), true);
  assert.equal(overpriced(up({ price: 140 })), true);
  assert.equal(overpriced(up()), false);
  assert.equal(overpriced(down({ price: 140 })), false); // è già tra le vendite per calo
});

test('ogni suggerimento dice perché e porta tutti i dati; ordine per importanza economica', () => {
  const etf = (o) => up({ type: 'etf', mcap: null, hM: 0.06, hM3: 0.16, tgtUp: null, ...o });
  const list = [etf({ symbol: 'A', name: 'MSCI World Health Care', day: 0.016 }), etf({ symbol: 'B', name: 'S&P US Health Care', day: 0.025, real5: 0.2 }), etf({ symbol: 'C', name: 'STOXX Europe Healthcare', day: 0.03, price: 140 })];
  assert.deepEqual(ranked(list, 'surge').etf.map((v) => v.symbol), ['B', 'A']); // prima quello che può rendere di più; C è troppo caro
  const b = liveBoard(list);
  assert.deepEqual(b.pricey.etf.map((v) => v.symbol), ['C']);
  const [first] = b.surge.etf;
  assert.match(first.why[0], /Forte rialzo oggi: \+2,5% \(\+250 € su 10\.000 €; soglia \+1,5%\)/);
  assert.match(first.why.join('|'), /Rialzo stabile e continuo.*Prezzo conveniente: \+10% rispetto alla media a 90 giorni/);
  assert.equal(first.data.length, DATA_LABELS.length);
  assert.deepEqual([first.data[0], first.data[1], first.data[8]], ['110,00 €', '+2,5%', '100,00 € (prezzo +10%)']);
  assert.match(whyOf(down(), 'fall')[0], /Forte calo oggi: −7,0% \(−700 € su 10\.000 €/);
  assert.match(first.why.join('|'), /comprando ora il guadagno netto reale a 5 anni è \+20,0% \(\+2\.000 € su 10\.000 €\)/);
  assert.equal(dataOf(up({ avg90: null }))[8], 'n.d.');
  // nelle notifiche: ETF prima delle azioni, una scheda per strumento
  const m = liveMessages({ surge: [up({ name: 'Alfa' }), ...ranked(list, 'surge').etf] }, [], now);
  assert.deepEqual(m.map((x) => x.title), ['🚀 Da comprare (ETF): S&P US Health Care', '🚀 Da comprare (ETF): MSCI World Health Care', '🚀 Da comprare (azione): Alfa']);
  assert.match(m[0].body, /^US0000000001\n🚀 Forte rialzo oggi: \+2,5% \(\+250 € su 10\.000 €/);
});

test('prezzo conveniente = margine di guadagno: senza, lo strumento in rialzo passa tra gli sconvenienti', () => {
  for (const o of [{ real5: 0 }, { real5: -0.3 }, { real5: null }, { tgtUp: -0.05 }, { price: 125 }]) {
    assert.deepEqual([surging(up(o)), steady(up({ hM3: 0.15, ...o })), overpriced(up(o))], [false, false, true], JSON.stringify(o));
  }
  assert.equal(surging(up({ tgtUp: 0.1 })), true);
  assert.equal(overpriced(up({ day: 0, hW: -0.01, net: -0.3 })), false); // non sale: non è una tentazione di acquisto
  const why = whyOf(up({ tgtUp: -0.12, net: -0.2, expLoss: 0.1, real5: -0.3 }), 'pricey');
  assert.match(why[0], /In rialzo \(oggi \+4,0%.*non conviene comprare/);
  assert.match(why.join('|'), /sopra l'obiettivo degli analisti \(−12%\).*guadagno netto reale a 5 anni non è positivo: −30,0% \(scenario centrale −20,0%, perdite attese −10,0%\)/);
  assert.equal(surging(up({ net: 0.01, probLoss: 0.6 })), true); // basta un guadagno atteso sopra zero
  // tra gli sconvenienti, prima quelli che stanno salendo
  const list = [up({ symbol: 'Q', name: 'Q', day: 0, hW: -0.01, price: 150 }), up({ symbol: 'P', name: 'P', net: -0.1, real5: -0.1 })];
  assert.deepEqual(ranked(list, 'pricey').stock.map((v) => v.symbol), ['P', 'Q']);
  assert.match(liveMessages({ pricey: [list[1]] }, [], now)[0].body, /guadagno netto reale a 5 anni −10%/);
});

test('con la verifica attiva un segnale vale solo con un prezzo di LS Exchange letto da poco', () => {
  const c = { ...LIVE, since: now - 30 * 60e3 };
  assert.deepEqual([surging(up(), c), surging(up({ checked: now - 31 * 60e3 }), c), surging(up({ checked: now - 60e3 }), c)], [false, false, true]);
  assert.equal(dropping(down(), c), false);
  assert.equal(dropping(down({ checked: now }), c), true);
  const b = liveBoard([up({ symbol: 'A', name: 'A' }), up({ symbol: 'B', name: 'B', checked: now })], 5, c);
  assert.deepEqual(b.surge.stock.map((v) => v.symbol), ['B']);
  assert.match(b.surge.stock[0].why.at(-1), /Prezzo di LS Exchange verificato il \d\d\/\d\d alle 11:00/);
  assert.match(b.surge.stock[0].data.at(-1), /^il \d\d\/\d\d alle 11:00$/);
  assert.equal(b.surge.stock[0].checked, now);
  assert.match(whyOf(down({ checked: now }), 'fall', c).at(-1), /verificato/);
  assert.match(whyOf(up({ price: 140, checked: now }), 'pricey', c).at(-1), /verificato/);
});

test('sedute di borsa: inizio di quella in corso o dell’ultima, e della prossima', () => {
  const at = (x) => Date.parse(x);
  const iso = (x) => new Date(x).toISOString().slice(0, 16);
  assert.equal(iso(sessionStart(at('2026-12-04T21:00:00Z'))), '2026-12-04T06:00'); // venerdì sera
  assert.equal(iso(nextSession(at('2026-12-04T21:00:00Z'))), '2026-12-07T06:00'); // lunedì
  assert.equal(iso(sessionStart(at('2026-12-05T10:00:00Z'))), '2026-12-04T06:00'); // sabato: vale la seduta di venerdì
  assert.equal(iso(sessionStart(at('2026-12-07T05:00:00Z'))), '2026-12-04T06:00'); // lunedì prima dell’apertura
  assert.equal(iso(sessionStart(at('2026-12-07T06:00:00Z'))), '2026-12-07T06:00');
  assert.equal(iso(nextSession(at('2026-12-07T12:00:00Z'))), '2026-12-08T06:00');
  // un aggiornamento sullo stesso strumento sostituisce la notifica precedente: stessa etichetta in ogni gruppo
  const tags = liveMessages({ surge: [up()], fall: [down()] }, [down({ change: -0.1 })], now).map((m) => m.tag);
  assert.deepEqual(tags, ['strumento-AAA', 'strumento-AAA', 'strumento-AAA']);
});

test('strumenti notificati: restano nel quadro con lo stato di adesso e data e ora dell’ultima verifica', () => {
  const c = { ...LIVE, since: now - 30 * 60e3 };
  const a = up({ symbol: 'A', name: 'A', checked: now - 60e3 });
  const b = down({ symbol: 'B', name: 'B', checked: now - 60e3 });
  let log = noteNotified({}, [a, b], { surge: [a], fall: [b] }, [], now - 3600e3);
  assert.deepEqual(Object.keys(log).sort(), ['A', 'B']);
  assert.equal(log.A.checked, now - 60e3);
  // un'ora dopo: A non sale più e non è stato riletto, B è ancora in calo; C è notificato adesso
  const a2 = up({ symbol: 'A', name: 'A', day: 0, hW: -0.01 });
  const c1 = up({ symbol: 'C', name: 'C', type: 'etf', checked: now });
  log = noteNotified(log, [a2, b, c1], { steady: [c1] }, [a2], now);
  assert.deepEqual(log.A.groups, ['surge', 'fall']);
  const q = notifiedBoard([a2, { ...b, checked: now }, c1], log, c);
  assert.deepEqual([q.stock.map((v) => v.symbol), q.etf.map((v) => v.symbol), q.count], [['A', 'B'], ['C'], { stock: 2, etf: 1 }]);
  const [qa, qb] = q.stock;
  assert.equal(qa.now, null);
  assert.match(qa.status, /in attesa di una nuova verifica/);
  assert.equal(qa.checked, now - 60e3); // resta l'ultima verifica nota, con la data
  assert.match(qa.data.at(-1), /^il \d\d\/\d\d alle 10:59$/);
  assert.match(qa.why.at(-1), /Notificato il \d\d\/\d\d alle 11:00/);
  assert.equal(qb.now, 'fall');
  assert.equal(qb.side, 'sell');
  assert.match(qb.status, /da vendere/);
  assert.equal(qb.notifiedAt, now - 3600e3);
  // dopo tre giorni senza altre notifiche esce dal registro
  assert.deepEqual(Object.keys(noteNotified(log, [], {}, [], now + NOTIFIED.days * 86400e3 - 1800e3)).sort(), ['A', 'C']);
  assert.deepEqual(Object.keys(noteNotified(log, [], {}, [], now + NOTIFIED.days * 86400e3 + 1)), []);
});

test('guadagno netto reale: scenario centrale meno perdite attese più il trend, lo stesso numero dell’app, e vale da soglia', () => {
  // dati pubblicati come per Cybersecurity USD (Acc), IE00072RHT03: centrale +6,1%, perdite attese 17,9%
  const v = signalView({ symbol: 'X', isin: 'I', name: 'N', type: 'etf' }, { priceEur: 10, changePct: 0.02, perf: { w: 0.1, w2: 0.2, m: 0.18, m3: 0.29, y: 0.6, sl: 0.005, wm: 0.016, a90: 9 } }, { sim: { netMedian: 0.0608, expLoss: 0.1794, probLoss: 0.456, vol1y: 0.36, mid: { 1: { m: 0.0144, e: 0.1035 }, 3: { netMedian: 0.0254, expLoss: 0.1556 } } }, forward: { expected: 0.0775, vol: 0.34 } });
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);
  near(v.real5, 0.0608 - 0.1794);
  near(v.real1, 0.0144 - 0.1035);
  near(v.real3, 0.0254 - 0.1556);
  assert.equal(surging(v), false); // sale forte, ma il guadagno netto reale è negativo: non è da comprare
  assert.equal(overpriced(v), true);
  assert.match(whyOf(v, 'pricey').join('|'), /guadagno netto reale a 5 anni non è positivo: −11,9% \(scenario centrale \+6,1%, perdite attese −17,9%\)/);
  // con il segnale di acquisto del trend live si aggiunge la stessa correzione usata dall'app
  near(realGain(good()), 0.1 + 0.25 * 0.3);
  assert.equal(realGain(good({ real5: null })), null);
  const d = dataOf(good());
  assert.deepEqual(d.slice(12, 17), ['+20,0%', '−10,0%', '+9,5%', '+12,5%', '+17,5%']);
});
