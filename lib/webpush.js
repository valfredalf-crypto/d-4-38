// Notifiche push del browser (Web Push) senza dipendenze: cifratura aes128gcm (RFC 8291) e firma VAPID (RFC 8292).
// Il telefono si iscrive dall'app «TR Segnali» (public/segnali) e consegna { endpoint, keys: { p256dh, auth } };
// scripts/segnali.js spedisce a quell'indirizzo. La chiave privata VAPID resta sul PC (data/cache), mai nel repository.
import crypto from 'node:crypto';

const b64u = (b) => Buffer.from(b).toString('base64url');
const fromB64u = (s) => Buffer.from(String(s), 'base64url');
const hkdf = (ikm, salt, info, len) => Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, len));

/** Coppia di chiavi VAPID (P-256) in base64url: la pubblica va nell'app, la privata resta a chi spedisce. */
export function generateVapidKeys() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return { publicKey: b64u(ecdh.getPublicKey()), privateKey: b64u(ecdh.getPrivateKey()) };
}

/** Intestazione Authorization per il servizio push dell'iscrizione: un JWT ES256 valido 12 ore per quell'origine. */
export function vapidHeader(endpoint, keys, subject, now = Date.now()) {
  const pub = fromB64u(keys.publicKey);
  const key = crypto.createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)), d: keys.privateKey } });
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const body = b64u(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject }));
  const sig = crypto.sign('sha256', Buffer.from(`${head}.${body}`), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${keys.publicKey}`;
}

/** Cifra `payload` per l'iscrizione: sale (16) ‖ dimensione del record (4) ‖ lunghezza chiave (1) ‖ chiave effimera (65) ‖ testo cifrato. */
export function encryptPayload(payload, subscription, { salt = crypto.randomBytes(16), localPrivateKey = null } = {}) {
  const ua = fromB64u(subscription.keys.p256dh);
  const auth = fromB64u(subscription.keys.auth);
  const ecdh = crypto.createECDH('prime256v1');
  if (localPrivateKey) ecdh.setPrivateKey(localPrivateKey);
  else ecdh.generateKeys();
  const as = ecdh.getPublicKey();
  const ikm = hkdf(ecdh.computeSecret(ua), auth, Buffer.concat([Buffer.from('WebPush: info\0'), ua, as]), 32);
  const cek = hkdf(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const text = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const head = Buffer.alloc(21);
  salt.copy(head, 0);
  head.writeUInt32BE(4096, 16);
  head[20] = as.length;
  return Buffer.concat([head, as, text]);
}

/** Decifra un corpo aes128gcm con le chiavi di chi riceve (privata P-256 e segreto auth): serve ai test. */
export function decryptPayload(body, { privateKey, auth }) {
  const salt = body.subarray(0, 16);
  const idLen = body[20];
  const as = body.subarray(21, 21 + idLen);
  const data = body.subarray(21 + idLen);
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.setPrivateKey(fromB64u(privateKey));
  const ikm = hkdf(ecdh.computeSecret(as), fromB64u(auth), Buffer.concat([Buffer.from('WebPush: info\0'), ecdh.getPublicKey(), as]), 32);
  const cek = hkdf(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12);
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(data.subarray(data.length - 16));
  const plain = Buffer.concat([d.update(data.subarray(0, data.length - 16)), d.final()]);
  return plain.subarray(0, plain.lastIndexOf(2)).toString('utf8');
}

/**
 * Spedisce una notifica. Restituisce { ok, status, gone }: `gone` quando l'iscrizione non esiste più (404/410) e va tolta.
 * `payload` oltre ~3.000 byte viene rifiutato: un record aes128gcm ne porta al massimo 4.096.
 */
export async function sendPush(subscription, payload, keys, { subject, ttl = 3600, topic = null, fetchImpl = fetch } = {}) {
  const data = Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload));
  if (data.length > 3000) throw new Error(`notifica troppo lunga: ${data.length} byte`);
  const res = await fetchImpl(subscription.endpoint, {
    method: 'POST',
    headers: { Authorization: vapidHeader(subscription.endpoint, keys, subject), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: String(ttl), Urgency: 'high', ...(topic ? { Topic: topic } : {}) },
    body: encryptPayload(data, subscription),
  });
  return { ok: res.ok, status: res.status, gone: res.status === 404 || res.status === 410 };
}
