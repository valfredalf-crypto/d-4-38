// Importazione del portafoglio da uno screenshot dell'app Trade Republic (richiesta dell'utente il 4/12/2026).
// Il testo dello screenshot viene letto nel browser (riconoscimento dei caratteri, app.js); qui stanno le funzioni pure che
// trasformano quel testo in righe { nome, valore in euro } e abbinano ogni nome a uno strumento dell'elenco.
// L'immagine non lascia il telefono e non c'è alcun accesso al conto: si usa solo ciò che l'utente fotografa e conferma.

// Righe dello screenshot che non sono posizioni
const SKIP = /^(?:portafogli|patrimonio|totale|liquidit|contanti|cash\b|saldo|investiment|rendiment|guadagn|perdit|oggi\b|da sempre|dall.acquisto|valore\b|ordini\b|ordine\b|risparmi|interessi|attivit|cerca\b|esplora\b|profilo\b|trade republic|max\b|1g\b|1s\b|1m\b|1a\b|scopri\b|home\b|notifiche\b)/i;
const NUM = /(\d{1,3}(?:[.  ]\d{3})+|\d+),(\d{2})(?!\d)/g;

/** Primo importo in euro della riga: { value, index } oppure null. Le percentuali («+3,20 %») non contano. */
export function amountIn(line) {
  let best = null;
  for (const m of line.matchAll(NUM)) {
    const after = line.slice(m.index + m[0].length, m.index + m[0].length + 3);
    const before = line.slice(Math.max(0, m.index - 2), m.index);
    if (/^\s*%/.test(after)) continue;
    const value = parseFloat(`${m[1].replace(/[.  ]/g, '')}.${m[2]}`);
    if (!Number.isFinite(value)) continue;
    const euro = /^\s*(€|EUR)/i.test(after) || /€\s*$/.test(before);
    if (euro) return { value, index: m.index - (/€\s*$/.test(before) ? 2 : 0) };
    best ??= { value, index: m.index };
  }
  return best;
}

/** Toglie dal nome i segni lasciati dal logo o dai simboli grafici. */
export function cleanName(s) {
  return String(s || '')
    .replace(/[|_~«»°•·▲▼↑↓+*=<>\[\]{}]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[^A-Za-z0-9À-ÿ]+/, '')
    .replace(/^(?:[A-Za-z@©®]\s+)+(?=[A-Za-z0-9]{2})/, '') // lettere isolate all'inizio: resti del logo
    .replace(/[\s.,;:\-–]+$/, '')
    .trim();
}

/** Dal testo letto nello screenshot alle posizioni: [{ name, amount, text }]. */
export function parseShotText(text) {
  const rows = [];
  let pending = null;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/\s+/g, ' ').trim();
    if (!line) continue;
    const am = amountIn(line);
    const name = cleanName(am ? line.slice(0, am.index) : line);
    const isName = name.length >= 3 && /[A-Za-zÀ-ÿ]{3}/.test(name);
    if (am) {
      const n = isName ? name : pending;
      if (n && !SKIP.test(n) && am.value > 0) rows.push({ name: n, amount: am.value, text: line });
      pending = null;
    } else pending = isName && !/%/.test(line) && !SKIP.test(name) ? name : null;
  }
  return rows;
}

// Parole che distinguono poco: contano meno nel confronto, ma servono a scegliere tra classi dello stesso fondo
const WEAK = new Set(['ucits', 'etf', 'etc', 'etn', 'the', 'inc', 'corp', 'corporation', 'ag', 'sa', 'se', 'plc', 'nv', 'spa', 'ltd', 'co', 'class', 'cl', 'eur', 'usd', 'gbp', 'chf', 'acc', 'dist', 'a', 'b', 'c', 'de', 'of', 'and', 'group', 'holding', 'holdings', 'adr', 'cdr']);
export const shotTokens = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
const weight = (t) => (WEAK.has(t) ? 0.3 : 1);

const FUZZY = 0.8;
// una lettera sbagliata, mancante o in più (errore tipico della lettura dei caratteri), solo per parole di almeno 5 lettere
function near(a, b) {
  if (a === b) return true;
  if (a.length < 5 || b.length < 5 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  let ea = a.length - 1;
  let eb = b.length - 1;
  while (ea >= i && eb >= i && a[ea] === b[eb]) { ea--; eb--; }
  return ea - i + 1 <= 1 && eb - i + 1 <= 1;
}

/** Indice degli strumenti per il confronto dei nomi: si costruisce una volta per elenco. */
export function shotIndex(instruments) {
  const items = [];
  const byPrefix = new Map();
  const seen = new Set();
  for (const inst of instruments || []) {
    if (!inst?.name || (inst.type !== 'etf' && inst.type !== 'stock' && inst.type !== 'crypto')) continue;
    const key = inst.isin || inst.symbol;
    if (seen.has(key)) continue; // lo stesso ISIN con due simboli conta una volta
    seen.add(key);
    const tokens = shotTokens(inst.name);
    const total = tokens.reduce((a, t) => a + weight(t), 0);
    const k = items.push({ inst, tokens, total }) - 1;
    for (const t of new Set(tokens)) {
      if (WEAK.has(t) || t.length < 2) continue;
      const p = t.slice(0, 3);
      if (!byPrefix.has(p)) byPrefix.set(p, []);
      byPrefix.get(p).push(k);
    }
  }
  return { items, byPrefix };
}

/**
 * Strumenti che somigliano di più al nome letto: [{ inst, score }] dal più simile, al massimo `n`.
 * Punteggio = quota delle parole del nome ritrovate nello strumento, corretta per quante parole dello strumento restano fuori.
 * L'ultima parola può essere troncata (l'app accorcia i nomi lunghi con «…»).
 */
export function matchShotName(name, index, n = 4) {
  const q = shotTokens(name);
  if (!q.length) return [];
  const raw = String(name).trim();
  const qTotal = q.reduce((a, t) => a + weight(t), 0);
  const cand = new Set();
  for (const t of q) if (!WEAK.has(t) && t.length >= 2) for (const k of index.byPrefix.get(t.slice(0, 3)) || []) cand.add(k);
  const out = [];
  for (const k of cand) {
    const it = index.items[k];
    const used = new Set();
    let got = 0;
    q.forEach((t, pos) => {
      let j = it.tokens.findIndex((x, jj) => !used.has(jj) && x === t);
      let w = 1;
      if (j < 0) {
        // una lettera diversa o l'ultima parola troncata: vale meno, così da sola non basta per un abbinamento sicuro
        j = it.tokens.findIndex((x, jj) => !used.has(jj) && near(t, x));
        if (j < 0 && pos === q.length - 1 && t.length >= 3) j = it.tokens.findIndex((x, jj) => !used.has(jj) && x.startsWith(t));
        w = FUZZY;
      }
      if (j >= 0) {
        used.add(j);
        got += weight(t) * w;
      }
    });
    if (!(got > 0)) continue;
    let covered = 0;
    for (const j of used) covered += weight(it.tokens[j]);
    const score = (got / qTotal) * (0.7 + 0.3 * (covered / it.total));
    // `exact`: il nome letto è identico a quello dello strumento, maiuscole e trattini compresi (distingue fondi di emittenti
    // diversi con le stesse parole, es. «NASDAQ 100 USD (Acc)» e «Nasdaq-100 USD (Acc)»)
    if (score >= 0.45) out.push({ inst: it.inst, score: Math.round(score * 1000) / 1000, exact: it.inst.name.trim() === raw });
  }
  return out.sort((a, b) => b.score - a.score || b.exact - a.exact || a.inst.name.length - b.inst.name.length || (a.inst.symbol < b.inst.symbol ? -1 : 1)).slice(0, n);
}

/** Abbinamento sicuro: punteggio alto e nessun altro strumento quasi alla pari; un nome identico vince su ogni variante. */
export function sureMatch(cands) {
  if (!cands?.length || cands[0].score < 0.85) return false;
  const gap = cands.length < 2 ? 1 : cands[0].score - cands[1].score;
  if (gap >= 0.08 || (cands[0].score >= 0.995 && gap > 0)) return true;
  return cands[0].exact && !cands[1]?.exact; // stesso punteggio, ma un solo nome identico a quello letto
}

/**
 * Applica le posizioni confermate al portafoglio. `mode` 'replace' = il portafoglio diventa quello dello screenshot;
 * 'merge' = aggiorna gli importi delle posizioni già presenti e aggiunge le nuove. ETF nella sezione ETF, il resto tra le azioni.
 * Restituisce { portfolio, added, updated }.
 */
export function applyShot(portfolio, positions, mode = 'replace') {
  const p = { ...portfolio, rows: [...(portfolio.rows || [])], stocks: [...(portfolio.stocks || [])], bonds: [...(portfolio.bonds || [])] };
  if (mode === 'replace') {
    p.rows = [];
    p.stocks = [];
    p.bonds = [];
  }
  const code = (x) => String(x || '').toUpperCase();
  let added = 0;
  let updated = 0;
  for (const pos of positions) {
    const id = code(pos.inst.isin || pos.inst.symbol);
    const amount = Math.round(pos.amount * 100) / 100;
    if (!id || !(amount > 0)) continue;
    const old = [...p.rows, ...p.stocks, ...p.bonds].find((r) => code(r.isin) === id);
    if (old) {
      old.amount = (mode === 'replace' ? old.amount || 0 : 0) + amount; // due righe dello stesso strumento nello screenshot si sommano
      updated++;
      continue;
    }
    const etf = pos.inst.type === 'etf';
    (etf ? p.rows : p.stocks).push({ isin: pos.inst.isin || pos.inst.symbol, name: pos.inst.name, amount, ter: etf ? 0.002 : 0, cagr: null, tax: 0.26, mdd: null });
    added++;
  }
  return { portfolio: p, added, updated };
}
