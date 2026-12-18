// Artefatti IBKR: mostra sul telefono le classifiche intere di ETF, azioni e cripto e gli scenari del portafoglio, letti dal PC dell'utente.
// Qui c'è solo il codice: l'indirizzo del PC e la chiave arrivano dal codice QR e restano su questo telefono.
'use strict';
const CODICE = /^([a-z0-9][a-z0-9-]{2,62})\.([0-9a-f]{64})$/;
const SEZIONI = [['etf', 'ETF'], ['azioni', 'Azioni'], ['portafoglio', 'Portafoglio'], ['cripto', 'Cripto']];
const NOMI = { 'Netto 1m': 'Netto a 1 mese', 'Netto 1a': 'Netto a 1 anno', 'Netto 3a': 'Netto a 3 anni', 'Volat.': 'Volatilità', '1 su 10 sotto': '1 caso su 10 sotto' };
const BREVI = { 'Netto 1m': '1 mese', 'Netto 1a': '1 anno', 'Netto 3a': '3 anni', 'Volat.': 'volat.', '1 su 10 sotto': '1 su 10 sotto' };
const MOTIVI = {
  netto: 'Netto atteso non positivo a 1 o a 3 anni.', perdita: 'A 3 anni la perdita è più probabile del guadagno.', storia: 'Meno di 3 anni di storia IBKR: rischio e qualità non misurabili.',
  prezzo: 'Prezzo di Trade Republic distante dall’ultimo prezzo IBKR.', rendimento: 'Rendimento di 1 anno diverso fra Trade Republic e IBKR.', dati: 'Dati insufficienti per il punteggio.',
};
const PERIODI = ['1 giorno', '1 sett.', '1 mese', '1 anno'];
const OGNI = 5 * 60e3;
const $ = (id) => document.getElementById(id);
const memoria = {
  leggi(k) { try { return localStorage.getItem('artefatti-' + k); } catch { return null; } },
  scrivi(k, v) { try { if (v === null) localStorage.removeItem('artefatti-' + k); else localStorage.setItem('artefatti-' + k, v); } catch { /* memoria non disponibile */ } },
};
const installata = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const quando = (t) => new Date(t).toLocaleString('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

function nodo(tag, classe, testo) {
  const n = document.createElement(tag);
  if (classe) n.className = classe;
  if (testo != null) n.textContent = testo;
  return n;
}
const testo = (v) => typeof v === 'string' && v.length <= 160;
/** Vero se i dati hanno la forma attesa: altrimenti resta l'ultima copia buona. */
function validi(d) {
  return d?.versione === 2 && Number.isFinite(Date.parse(d.generato)) && SEZIONI.every(([k]) => {
    const s = d[k], n = s?.colonne?.length;
    return testo(s?.titolo) && testo(s.nota) && testo(s.notaVariazioni) && Array.isArray(s.colonne) && s.colonne.every(testo) && Array.isArray(s.righe) && s.righe.length > 0
      && s.righe.every((r) => Array.isArray(r) && r.length === n && r.every(testo)) && Array.isArray(s.variazioni) && s.variazioni.length === s.righe.length
      && s.variazioni.every((v) => Array.isArray(v) && v.length === 4 && v.every(testo))
      && (s.motivi === undefined || (Array.isArray(s.motivi) && s.motivi.length === s.righe.length));
  });
}

const TIPI = ['pct', 'num', 'eur', 'text'];
/** Tabella con tutti gli indicatori di una scheda: stesse righe, nello stesso ordine, della classifica con lo stesso momento. */
function validaTabella(t, s, generato) {
  return t?.versione === 2 && t.generato === generato && Array.isArray(t.colonne) && t.colonne.every((c) => Array.isArray(c) && c.length === 4 && c.slice(0, 3).every(testo) && TIPI.includes(c[3]))
    && Array.isArray(t.valori) && t.valori.length === s.righe.length && t.valori.every((r) => Array.isArray(r) && r.length === t.colonne.length);
}
const cifre = (d) => new Intl.NumberFormat('it-IT', { useGrouping: 'always', minimumFractionDigits: d, maximumFractionDigits: d });
const F = [0, 2, 3, 5].reduce((a, d) => ({ ...a, [d]: cifre(d) }), {});
/** Valore di un indicatore come nelle pagine degli artefatti: due decimali, n.d. se manca. */
function mostraValore(v, tipo) {
  if (v === null || v === undefined || v === '') return 'n.d.';
  if (tipo === 'text') return String(v);
  if (!Number.isFinite(v)) return 'n.d.';
  const a = Math.abs(v), t = (tipo === 'eur' ? F[a >= 100 ? 2 : a >= 1 ? 3 : 5] : F[Number.isInteger(v) && tipo === 'num' ? 0 : 2]).format(v).replace('-', '−').replace(/^−(0(,0*)?)$/, '$1');
  return tipo === 'pct' ? t + '%' : tipo === 'eur' ? t + ' €' : t;
}

const tabelle = {}; // per scheda: { t: tabella, errore, lettura in corso }
let verso = 0; // 0 = il verso naturale della voce scelta, 1 = rovesciato
let codice = null, dati = null, letto = 0, errore = null, sezione = 'etf', inCorso = null, ordine = 'posto', cercato = '', disegnato = '';
const aperti = new Set(); // strumenti aperti: restano aperti quando i dati si aggiornano

function segno(v) { return v.startsWith('−') ? 'giu' : v.startsWith('+') ? 'su' : ''; }
function voce(dl, nome, valore, classe, sotto) {
  const d = nodo('div'), dd = nodo('dd', classe, valore);
  if (sotto) dd.append(nodo('small', '', sotto));
  d.append(nodo('dt', '', nome), dd);
  dl.append(d);
}
const numero = (v) => { const n = parseFloat(String(v).replace('−', '-').replace('+', '').replace(',', '.')); return Number.isFinite(n) ? n : null; };
function riga(s, k) {
  const r = s.righe[k], li = nodo('li'), scheda = nodo('details'), breve = nodo('div', 'breve'), testa = nodo('div', 'nome'), sommario = nodo('summary'), dentro = nodo('div', 'dentro'), stime = nodo('dl', 'stime'), variazioni = nodo('dl', 'var');
  const m = r[0].match(/^(\d+|–)\. (.*)$/), nome = m ? m[2] : r[0], isin = s.isin?.[k], chiave = `${sezione}|${isin ?? nome}`;
  testa.append(nodo('span', 'n', m ? m[1] : ''), nodo('b', '', nome));
  for (let i = 1; i < r.length; i++) {
    const c = s.colonne[i];
    if (c === 'Punti') { const p = nodo('span', 'punti'); p.append(nodo('strong', '', r[i]), ' punti'); testa.append(p); continue; }
    const prob = s.colonne[i + 1] === 'Prob.' ? r[i + 1] : null, colore = c === 'Volat.' ? '' : segno(r[i]), x = nodo('span', '', `${BREVI[c] ?? c} `);
    x.append(nodo('b', colore, r[i])); breve.append(x);
    voce(stime, NOMI[c] ?? c, r[i], colore, prob && `probabilità ${prob}`);
    if (prob) i++;
  }
  PERIODI.forEach((p, i) => voce(variazioni, p, s.variazioni[k][i], segno(s.variazioni[k][i])));
  if (ordine[0] === 'i') { // ordinati per un indicatore: il suo valore si legge senza aprire
    const c = tabella()?.colonne[+ordine.slice(1)], x = nodo('span', 'scelto', `${c?.[2] ?? ''} `);
    if (c) { x.append(nodo('b', '', mostraValore(tabella().valori[k][+ordine.slice(1)], c[3]))); breve.prepend(x); }
  }
  sommario.append(testa, breve);
  const perche = s.motivi?.[k];
  if (perche) dentro.append(nodo('p', 'motivo', MOTIVI[perche] ?? 'Non in classifica.'));
  dentro.append(stime, variazioni);
  if (isin) dentro.append(nodo('p', 'piccola', `ISIN ${isin}`));
  const tutti = nodo('div', 'tutti');
  dentro.append(tutti);
  const riempi = () => { if (scheda.open && !tutti.firstChild) schedaIndicatori(tutti, k); };
  scheda.append(sommario, dentro);
  scheda.open = aperti.has(chiave);
  scheda.addEventListener('toggle', () => { if (scheda.open) aperti.add(chiave); else aperti.delete(chiave); riempi(); });
  riempi();
  li.append(scheda);
  return li;
}
const tabella = () => tabelle[sezione]?.t ?? null;
/** Tutti gli indicatori di uno strumento, divisi per gruppo come nelle pagine degli artefatti. */
function schedaIndicatori(dove, k) {
  const t = tabella();
  if (!t) return dove.replaceChildren(nodo('p', 'piccola', tabelle[sezione]?.errore ?? 'Lettura di tutti gli indicatori…'));
  const gruppi = new Map();
  t.colonne.forEach(([, g], i) => { if (!gruppi.has(g)) gruppi.set(g, []); gruppi.get(g).push(i); });
  dove.replaceChildren(nodo('h3', '', `Tutti gli indicatori (${t.colonne.length})`));
  for (const [g, quali] of gruppi) {
    const d = nodo('details', 'gruppo-ind'), dl = nodo('dl', 'ind');
    for (const i of quali) { const x = nodo('div'); x.append(nodo('dt', '', t.colonne[i][2]), nodo('dd', t.colonne[i][3] === 'text' ? 'testo' : '', mostraValore(t.valori[k][i], t.colonne[i][3]))); dl.append(x); }
    const titolo = nodo('summary', '', g);
    titolo.append(nodo('small', '', ` ${quali.length}`));
    d.append(titolo, dl); d.open = true;
    dove.append(d);
  }
}
/** Legge dal PC la tabella della scheda aperta, se non è già quella giusta. */
function leggiTabella() {
  const k = sezione, s = dati?.[k], generato = dati?.generato, x = (tabelle[k] ??= {});
  if (!codice || !s || s.motivi === undefined || x.inCorso || x.t?.generato === generato) return;
  if (!x.t) { try { const m = JSON.parse(memoria.leggi('ind-' + k)); if (validaTabella(m, s, generato)) { x.t = m; disegnato = ''; return mostra(); } } catch { /* copia illeggibile */ } }
  const usato = codice;
  x.inCorso = (async () => {
    const e = await chiedi(`?elenco=${k}&indicatori=1`, (d) => validaTabella(d, s, generato));
    x.inCorso = null;
    if (codice !== usato || dati?.generato !== generato) return leggiTabella();
    x.errore = e.d ? null : `${e.errore} Gli altri indicatori arrivano alla prossima lettura.`;
    if (e.d) { x.t = e.d; memoria.scrivi('ind-' + k, JSON.stringify(e.d)); }
    disegnato = '';
    mostra(false);
  })();
}

/** Voci di «Ordina per»: il posto dello screener e ogni colonna con un numero. Le colonne hanno nomi ripetuti: conta la posizione. */
function voci(s) {
  const v = [['posto', 'Classifica']];
  s.colonne.forEach((c, i) => { if (i && c !== 'Prob.' && c !== 'Punti') v.push([`c${i}`, NOMI[c] ?? c]); });
  PERIODI.forEach((p, i) => v.push([`v${i}`, `Variazione ${p}`]));
  tabella()?.colonne.forEach(([, g, e, t], i) => { if (t !== 'text') v.push([`i${i}`, e, g]); });
  return v;
}
/** Indici delle righe da mostrare: prima chi è in classifica, poi gli altri, ognuno nell'ordine scelto. Senza dato in fondo. */
function scelte(s) {
  const cerca = cercato.trim().toLowerCase().split(/\s+/).filter(Boolean), i = +ordine.slice(1);
  const valore = (k) => (ordine[0] === 'i' ? tabella().valori[k][i] : numero(ordine[0] === 'c' ? s.righe[k][i] : s.variazioni[k][i])), giro = (ordine[0] === 'c' && s.colonne[i] === 'Volat.' ? 1 : -1) * (verso ? -1 : 1);
  const trovati = s.righe.map((_, k) => k).filter((k) => cerca.every((p) => `${s.righe[k][0]} ${s.isin?.[k] ?? ''}`.toLowerCase().includes(p)));
  if (ordine === 'posto') { if (verso) trovati.reverse(); } else trovati.sort((a, b) => { const x = valore(a), y = valore(b); return x === null || y === null ? (x === null) - (y === null) : giro * (x - y) || a - b; });
  return [trovati.filter((k) => !s.motivi?.[k]), trovati.filter((k) => s.motivi?.[k])];
}
function elenco(s) {
  const lungo = s.righe.length > 10, quale = JSON.stringify([dati.generato, sezione, ordine, verso, cercato, !!tabella()]);
  if (quale === disegnato) return; // niente di nuovo: la lista resta dov'è
  disegnato = quale;
  $('cerca').hidden = $('conta').hidden = $('inverti').hidden = !lungo;
  const opzioni = voci(s);
  if (!lungo || !opzioni.some(([k]) => k === ordine)) ordine = 'posto';
  const menu = $('ordine');
  menu.replaceChildren();
  let gruppo = null;
  for (const [k, l, g] of opzioni) {
    const o = nodo('option', '', l); o.value = k;
    if (g && gruppo?.label !== g) { gruppo = [...menu.querySelectorAll('optgroup')].find((x) => x.label === g) ?? nodo('optgroup'); gruppo.label = g; menu.append(gruppo); }
    (g ? gruppo : menu).append(o);
  }
  $('ordine').value = ordine;
  const [dentro, fuori] = scelte(s), tutti = s.righe.length, inClassifica = s.righe.filter((_, k) => !s.motivi?.[k]).length;
  $('conta').textContent = cercato.trim() ? `${dentro.length + fuori.length} trovati su ${tutti}.` : `${inClassifica} in classifica${tutti > inClassifica ? `, ${tutti - inClassifica} fuori classifica in fondo` : ''}. Tocca un nome per i dettagli.`;
  const li = dentro.map((k) => riga(s, k));
  if (fuori.length) { const g = nodo('li', 'gruppo', `Fuori classifica (${fuori.length})`); g.append(nodo('small', '', 'Non superano i filtri dell’analisi: tocca un nome per il motivo.')); li.push(g, ...fuori.map((k) => riga(s, k))); }
  $('righe').replaceChildren(...li);
}
function mostra(leggi = true) {
  const collegato = !!codice, s = dati?.[sezione];
  $('collega').hidden = collegato;
  $('installa').hidden = !collegato || installata;
  $('schede').hidden = $('classifica').hidden = !collegato || !s;
  $('aggiorna').hidden = $('scollega').hidden = !collegato;
  $('aggiorna').disabled = !!inCorso;
  const st = $('stato');
  st.classList.toggle('vecchio', !!errore);
  if (!collegato) st.textContent = 'Telefono non ancora collegato al PC.';
  else if (errore) st.textContent = `${errore} ${dati ? `Qui sotto l’ultima copia, letta il ${quando(letto)}.` : ''}`;
  else st.textContent = dati ? `Dati letti dal PC il ${quando(letto)}.` : 'Lettura dal PC…';
  for (const b of $('schede').querySelectorAll('button')) b.setAttribute('aria-selected', String(b.dataset.s === sezione));
  if (!s) return;
  $('titolo').textContent = s.titolo;
  if (leggi) leggiTabella();
  elenco(s);
  $('note').textContent = `${s.colonne.includes('Punti') ? 'Punti da 0 a 100, dall’analisi finale. ' : 'Ordine: netto atteso a 1 mese. '}${s.nota}. ${s.notaVariazioni}.${sezione === 'portafoglio' ? ' «1 caso su 10 sotto»: a 3 anni, nel decimo peggiore dei casi simulati il risultato sta sotto questo valore.' : ''} n.d. = dato non disponibile.`;
}

async function chiedi(via = '', buoni = validi) {
  const [, nome, chiave] = codice.match(CODICE), stop = new AbortController(), t = setTimeout(() => stop.abort(), via ? 25000 : 12000);
  try {
    const ts = nome.startsWith('ts-'), host = ts ? `${nome.slice(3)}.tail4fd09d.ts.net` : `${nome}.ngrok-free.dev`;
    const r = await fetch(`https://${host}/pannello-trendspider${via}`, { headers: ts ? { 'x-api-key': chiave } : { 'x-api-key': chiave, 'ngrok-skip-browser-warning': '1' }, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', signal: stop.signal });
    if (r.status === 404) return { errore: 'Il PC non riconosce questo telefono: va ricollegato con il codice QR.' };
    const d = r.ok ? await r.json().catch(() => null) : null;
    return buoni(d) ? { d } : { errore: 'Il PC risponde, ma i dati non sono pronti.' };
  } catch { return { rete: true, errore: 'PC non raggiungibile.' }; } finally { clearTimeout(t); }
}
/** Legge dal PC; se la rete non risponde ritenta una volta. Una lettura alla volta. */
function aggiorna() {
  if (!codice) return mostra();
  inCorso ??= (async () => {
    const usato = codice;
    let e = await chiedi();
    if (e.rete) { await new Promise((r) => setTimeout(r, 1500)); if (codice === usato) e = await chiedi(); }
    inCorso = null;
    if (codice !== usato) return aggiorna(); // ricollegato nel frattempo
    errore = e.errore ?? null;
    if (e.d) { dati = e.d; letto = Date.now(); memoria.scrivi('dati', JSON.stringify({ dati, letto })); }
    mostra();
  })();
  mostra();
  return inCorso;
}
/** Accetta il codice da solo o l'indirizzo intero che lo contiene. */
function collega(t) {
  const c = String(t ?? '').trim().split('#').pop().trim();
  if (!CODICE.test(c)) return false;
  if (c !== codice) { dati = null; errore = null; memoria.scrivi('dati', null); for (const k of Object.keys(tabelle)) delete tabelle[k]; }
  codice = c;
  memoria.scrivi('codice', c);
  aggiorna();
  return true;
}

for (const [k, l] of SEZIONI) {
  const b = nodo('button', '', l);
  b.type = 'button'; b.dataset.s = k; b.setAttribute('role', 'tab');
  b.addEventListener('click', () => { sezione = k; cercato = $('testo').value = ''; ordine = 'posto'; verso = 0; memoria.scrivi('sezione', k); mostra(); scrollTo(0, 0); });
  $('schede').firstElementChild.append(b);
}
$('testo').addEventListener('input', () => { cercato = $('testo').value; mostra(); });
$('ordine').addEventListener('change', () => { ordine = $('ordine').value; verso = 0; mostra(); });
$('inverti').addEventListener('click', () => { verso = 1 - verso; mostra(); });
$('aggiorna').addEventListener('click', aggiorna);
$('salva').addEventListener('click', () => { $('esito').textContent = collega($('codice').value) ? '' : 'Codice non valido: copialo per intero.'; if (codice) $('codice').value = ''; });
$('incolla').addEventListener('click', async () => {
  try { $('codice').value = await navigator.clipboard.readText(); $('salva').click(); } catch { $('esito').textContent = 'Tieni premuto nel riquadro e scegli Incolla.'; }
});
$('copia').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(codice); $('copiato').textContent = 'Copiato.'; } catch { $('copiato').textContent = 'Copia non riuscita.'; }
});
$('scollega').addEventListener('click', () => {
  codice = dati = errore = null; disegnato = '';
  for (const k of ['codice', 'dati', ...SEZIONI.map(([x]) => 'ind-' + x)]) memoria.scrivi(k, null);
  for (const k of Object.keys(tabelle)) delete tabelle[k];
  history.replaceState(null, '', location.pathname);
  mostra();
});
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') aggiorna(); });
addEventListener('online', aggiorna);
setInterval(() => { if (document.visibilityState === 'visible') aggiorna(); }, OGNI);

const salvato = memoria.leggi('codice'), nelLink = location.hash.slice(1);
codice = CODICE.test(salvato ?? '') ? salvato : null;
try { const m = JSON.parse(memoria.leggi('dati')); if (codice && m && validi(m.dati)) ({ dati, letto } = m); } catch { /* copia illeggibile */ }
if (SEZIONI.some(([k]) => k === memoria.leggi('sezione'))) sezione = memoria.leggi('sezione');
// dal QR il codice arriva nell'indirizzo. In Safari ci resta, così passa all'icona; nell'app vale quello già salvato
if (CODICE.test(nelLink) && (!installata || !codice)) collega(nelLink); else aggiorna();
if (installata && location.hash) history.replaceState(null, '', location.pathname);
addEventListener('hashchange', () => { if (CODICE.test(location.hash.slice(1))) collega(location.hash); });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js', { scope: './' }).catch(() => {});
