import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { SIG, SIG_TYPE, buyCandidate, falling, reliable, stretch, rising, veryStrong, liveTrend, liveSignals, evaluateSignals, buyMessage, buyMessages, sellMessage, sellListMessages, liveBoard, signalView } from '../lib/signals.js';
import { generateVapidKeys, vapidHeader, encryptPayload, decryptPayload, sendPush } from '../lib/webpush.js';

const good = (o = {}) => ({ symbol: 'AAA', isin: 'US0000000001', name: 'Alfa', type: 'stock', leveraged: false, price: 110, avg90: 100, hW: 0.02, hW2: 0.04, hM: 0.12, hM3: 0.3, hY: 0.4, trend: 0.003, expected: 0.09, net: 0.2, balanced: 0.1, probLoss: 0.38, vol: 0.25, vol1: 0.24, ...o });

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

test('un segnale parte solo se confermato due volte, una volta sola, e solo per i primi per guadagno netto', () => {
  const many = Array.from({ length: 7 }, (_, k) => good({ symbol: `S${k}`, name: `Società ${k}`, net: 0.5 - k * 0.05 }));
  let r = evaluateSignals(many, {}, { now: 1e12 });
  assert.equal(r.buys.length, 0); // primo giro: niente
  r = evaluateSignals(many, r.state, { now: 1e12 + 9e5 });
  assert.deepEqual(r.buys.map((v) => v.symbol), ['S0', 'S1', 'S2', 'S3', 'S4']); // i primi 5 per netto
  assert.deepEqual(r.buys.map((v) => v.rank), [1, 2, 3, 4, 5]);
  const again = evaluateSignals(many, r.state, { now: 1e12 + 18e5 });
  assert.equal(again.buys.length, 0); // già segnalati
  // un candidato che sparisce per un giro e torna non viene segnalato di nuovo finché il rialzo non decade
  const dip = many.map((v) => (v.symbol === 'S0' ? { ...v, hW: -0.001 } : v));
  const r3 = evaluateSignals(dip, again.state, { now: 1e12 + 27e5 });
  const r4 = evaluateSignals(many, r3.state, { now: 1e12 + 36e5 });
  const r5 = evaluateSignals(many, r4.state, { now: 1e12 + 45e5 });
  assert.equal(r4.buys.length + r5.buys.length, 0);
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

test('suggerimenti di adesso: primi per tipo, comprare per netto più alto e vendere per netto più basso', () => {
  const vs = [good({ symbol: 'A', name: 'A', net: 0.2 }), good({ symbol: 'B', name: 'B', net: 0.3 }), good({ symbol: 'E', name: 'E', type: 'etf', net: 0.15 }), good({ symbol: 'X', name: 'X', hW: -0.03, hW2: -0.05, hM: -0.09, trend: -0.002, net: -0.1 }), good({ symbol: 'Y', name: 'Y', hW: -0.03, hW2: -0.05, hM: -0.2, trend: -0.002, net: 0.05, expected: 0.03 }), good({ symbol: 'Z', name: 'Z', type: 'etf', hW: -0.01, hW2: -0.02, hM: -0.05, trend: -0.001, net: 0.02, expected: 0.03 })];
  const s = liveSignals(vs, 1);
  assert.deepEqual([s.buy.stock.map((v) => v.symbol), s.buy.etf.map((v) => v.symbol)], [['B'], ['E']]);
  assert.deepEqual([s.sell.stock.map((v) => v.symbol), s.sell.etf.map((v) => v.symbol)], [['X'], ['Z']]);
  assert.deepEqual(liveSignals(vs).buy.stock.map((v) => v.symbol), ['B', 'A']);
});

test('la stessa società con due quotazioni conta una volta sola', () => {
  const two = [good({ symbol: 'D1', name: 'Walt Disney', net: 0.2 }), good({ symbol: 'D2', name: 'Walt Disney (CDR)', net: 0.16 })];
  assert.deepEqual(evaluateSignals(two, {}).candidates.map((v) => v.symbol), ['D1']);
});

test('vendita di uno strumento segnalato: confermata due volte, poi può ripartire un nuovo acquisto', () => {
  let r = evaluateSignals([good()], {}, { now: 1e12 });
  r = evaluateSignals([good()], r.state, { now: 1e12 + 9e5 });
  assert.equal(r.buys.length, 1);
  assert.equal(r.state.track.AAA.price, 110);
  const down = good({ price: 97, hW: -0.04, hW2: -0.06, hM: -0.03, trend: -0.004 }); // −11,8% dal segnale
  let s = evaluateSignals([down], r.state, { now: 1e12 + 18e5 });
  assert.equal(s.sells.length, 0);
  s = evaluateSignals([down], s.state, { now: 1e12 + 27e5 });
  assert.equal(s.sells.length, 1);
  assert.equal(s.sells[0].source, 'segnalato');
  assert.ok(Math.abs(s.sells[0].change - (97 / 110 - 1)) < 1e-9);
  assert.equal(s.state.track.AAA, undefined);
  assert.equal(s.state.buy.AAA, undefined);
  // dopo 90 giorni uno strumento segnalato non è più seguito
  const old = evaluateSignals([down], r.state, { now: 1e12 + 9e5 + (SIG.trackDays + 1) * 86400e3 });
  assert.equal(old.state.track.AAA, undefined);
  assert.equal(old.sells.length, 0);
});

test('strumenti sotto osservazione: una notifica per calo, per simbolo o ISIN', () => {
  const down = good({ hW: -0.03, hW2: -0.05, hM: -0.1, trend: -0.002 });
  let r = evaluateSignals([down], {}, { watchlist: ['US0000000001'] });
  r = evaluateSignals([down], r.state, { watchlist: ['US0000000001'] });
  assert.equal(r.sells.length, 1);
  assert.equal(r.sells[0].source, 'osservato');
  assert.equal(evaluateSignals([down], r.state, { watchlist: ['US0000000001'] }).sells.length, 0);
  assert.equal(evaluateSignals([down], {}, { watchlist: [] }).state.watch.AAA, undefined);
});

test('testi delle notifiche e lettura dei dati pubblicati', () => {
  const b = buyMessage({ ...good(), rank: 1 });
  assert.match(b.title, /Da comprare \(azione\): Alfa/);
  assert.match(b.body, /US0000000001/);
  assert.match(b.body, /\+2\.000 € su 10\.000 €/);
  assert.match(b.body, /non una garanzia/);
  const s = sellMessage({ ...good({ hW: -0.03, hW2: -0.05, hM: -0.09 }), change: -0.12 });
  assert.match(s.title, /Da vendere: Alfa/);
  assert.match(s.body, /−12,0% dal segnale di acquisto/);
  const v = signalView({ symbol: 'X', isin: 'I', name: 'N', type: 'etf' }, { priceEur: 10, perf: { w: 0.01, w2: 0.02, m: 0.1, m3: 0.3, y: 0.2, sl: 0.002, wm: 0.004, a90: 9 } }, { sim: { netMedian: 0.2, balanced: 0.1, probLoss: 0.3, vol1y: 0.2 }, forward: { expected: 0.08, vol: 0.21 } });
  assert.equal(v.trend, 0.003);
  assert.equal(v.avg90, 9);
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

test('molti segnali insieme: un riepilogo per tipo invece di una notifica per strumento', () => {
  const mk = (k, type) => ({ ...good({ symbol: `${type}${k}`, name: `${type} ${k}`, type }), rank: k });
  const few = [mk(1, 'stock'), mk(1, 'etf')];
  assert.equal(buyMessages(few).length, 2);
  assert.match(buyMessages(few)[0].title, /Da comprare \(azione\)/);
  const many = [mk(1, 'stock'), mk(2, 'stock'), mk(3, 'stock'), mk(1, 'etf'), mk(2, 'etf')];
  const m = buyMessages(many);
  assert.deepEqual(m.map((x) => x.title), ['🟢 Da comprare: 3 azioni', '🟢 Da comprare: 2 ETF']);
  assert.match(m[0].body, /1\. stock 1 \(US0000000001\)/);
  assert.ok(Buffer.byteLength(JSON.stringify(m[0])) < 3000);
  assert.equal(buyMessages([mk(1, 'stock'), mk(2, 'stock'), mk(3, 'stock'), mk(1, 'etf')])[1].title, '🟢 Da comprare (ETF): etf 1');
});

test('vendite su tutto l’elenco: calo atteso e prezzo sconveniente, confermati due volte e una volta sola', () => {
  const drop = good({ symbol: 'D', name: 'Delta', hW: -0.03, hW2: -0.05, hM: -0.1, trend: -0.002, net: -0.05 });
  const dear = good({ symbol: 'R', name: 'Rho', price: 130 });
  const solid = good({ symbol: 'S', name: 'Sigma', hW: -0.03, hW2: -0.05, hM: -0.1, trend: -0.002 }); // calo non atteso dal modello
  let r = evaluateSignals([drop, dear, solid], {});
  assert.deepEqual([r.falls.length, r.pricey.length], [0, 0]);
  r = evaluateSignals([drop, dear, solid], r.state);
  assert.deepEqual([r.falls.map((v) => v.symbol), r.pricey.map((v) => v.symbol)], [['D'], ['R']]);
  const again = evaluateSignals([drop, dear, solid], r.state);
  assert.deepEqual([again.falls.length, again.pricey.length], [0, 0]);
  assert.match(sellListMessages(r.falls, 'fall')[0].body, /calo significativo e stabile ✔ calo atteso. 1\. Delta/);
  assert.match(sellListMessages(r.pricey, 'pricey')[0].title, /Prezzo sconveniente: 1 azioni/);
  assert.match(buyMessage({ ...good(), rank: 1 }).body, /forte rialzo ✔ stabile ✔ atteso ✔ prezzo conveniente/);
});

test('quadro dei suggerimenti live: tre liste per tipo con i valori mostrati', () => {
  const b = liveBoard([good({ symbol: 'A', name: 'A' }), good({ symbol: 'R', name: 'R', price: 130 }), good({ symbol: 'D', name: 'D', type: 'etf', hW: -0.03, hW2: -0.05, hM: -0.1, trend: -0.002, net: -0.05 })]);
  assert.deepEqual([b.buy.stock.map((v) => v.symbol), b.sell.etf.map((v) => v.symbol), b.pricey.stock.map((v) => v.symbol)], [['A'], ['D'], ['R']]);
  assert.ok(Math.abs(b.pricey.stock[0].stretch - 0.3) < 1e-9);
});
