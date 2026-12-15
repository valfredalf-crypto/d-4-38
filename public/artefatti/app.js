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
  sommario.append(testa, breve);
  const perche = s.motivi?.[k];
  if (perche) dentro.append(nodo('p', 'motivo', MOTIVI[perche] ?? 'Non in classifica.'));
  dentro.append(stime, variazioni);
  if (isin) dentro.append(nodo('p', 'piccola', `ISIN ${isin}`));
  scheda.append(sommario, dentro);
  scheda.open = aperti.has(chiave);
  scheda.addEventListener('toggle', () => { if (scheda.open) aperti.add(chiave); else aperti.delete(chiave); });
  li.append(scheda);
  return li;
}
/** Voci di «Ordina per»: il posto dello screener e ogni colonna con un numero. Le colonne hanno nomi ripetuti: conta la posizione. */
function voci(s) {
  const v = [['posto', 'Classifica']];
  s.colonne.forEach((c, i) => { if (i && c !== 'Prob.' && c !== 'Punti') v.push([`c${i}`, NOMI[c] ?? c]); });
  PERIODI.forEach((p, i) => v.push([`v${i}`, `Variazione ${p}`]));
  return v;
}
/** Indici delle righe da mostrare: prima chi è in classifica, poi gli altri, ognuno nell'ordine scelto. Senza dato in fondo. */
function scelte(s) {
  const cerca = cercato.trim().toLowerCase().split(/\s+/).filter(Boolean), i = +ordine.slice(1);
  const valore = (k) => numero(ordine[0] === 'c' ? s.righe[k][i] : s.variazioni[k][i]), verso = ordine[0] === 'c' && s.colonne[i] === 'Volat.' ? 1 : -1;
  const trovati = s.righe.map((_, k) => k).filter((k) => cerca.every((p) => `${s.righe[k][0]} ${s.isin?.[k] ?? ''}`.toLowerCase().includes(p)));
  if (ordine !== 'posto') trovati.sort((a, b) => { const x = valore(a), y = valore(b); return x === null || y === null ? (x === null) - (y === null) : verso * (x - y) || a - b; });
  return [trovati.filter((k) => !s.motivi?.[k]), trovati.filter((k) => s.motivi?.[k])];
}
function elenco(s) {
  const lungo = s.righe.length > 10, quale = JSON.stringify([dati.generato, sezione, ordine, cercato]);
  if (quale === disegnato) return; // niente di nuovo: la lista resta dov'è
  disegnato = quale;
  $('cerca').hidden = $('conta').hidden = !lungo;
  const opzioni = voci(s);
  if (!lungo || !opzioni.some(([k]) => k === ordine)) ordine = 'posto';
  $('ordine').replaceChildren(...opzioni.map(([k, l]) => { const o = nodo('option', '', l); o.value = k; return o; }));
  $('ordine').value = ordine;
  const [dentro, fuori] = scelte(s), tutti = s.righe.length, inClassifica = s.righe.filter((_, k) => !s.motivi?.[k]).length;
  $('conta').textContent = cercato.trim() ? `${dentro.length + fuori.length} trovati su ${tutti}.` : `${inClassifica} in classifica${tutti > inClassifica ? `, ${tutti - inClassifica} fuori classifica in fondo` : ''}. Tocca un nome per i dettagli.`;
  const li = dentro.map((k) => riga(s, k));
  if (fuori.length) { const g = nodo('li', 'gruppo', `Fuori classifica (${fuori.length})`); g.append(nodo('small', '', 'Non superano i filtri dell’analisi: tocca un nome per il motivo.')); li.push(g, ...fuori.map((k) => riga(s, k))); }
  $('righe').replaceChildren(...li);
}
function mostra() {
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
  elenco(s);
  $('note').textContent = `${s.colonne.includes('Punti') ? 'Punti da 0 a 100, dall’analisi finale. ' : 'Ordine: netto atteso a 1 mese. '}${s.nota}. ${s.notaVariazioni}.${sezione === 'portafoglio' ? ' «1 caso su 10 sotto»: a 3 anni, nel decimo peggiore dei casi simulati il risultato sta sotto questo valore.' : ''} n.d. = dato non disponibile.`;
}

async function chiedi() {
  const [, nome, chiave] = codice.match(CODICE), stop = new AbortController(), t = setTimeout(() => stop.abort(), 12000);
  try {
    const r = await fetch(`https://${nome}.ngrok-free.dev/pannello-trendspider`, { headers: { 'x-api-key': chiave, 'ngrok-skip-browser-warning': '1' }, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', signal: stop.signal });
    if (r.status === 404) return { errore: 'Il PC non riconosce questo telefono: va ricollegato con il codice QR.' };
    const d = r.ok ? await r.json().catch(() => null) : null;
    return validi(d) ? { d } : { errore: 'Il PC risponde, ma i dati non sono pronti.' };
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
  if (c !== codice) { dati = null; errore = null; memoria.scrivi('dati', null); }
  codice = c;
  memoria.scrivi('codice', c);
  aggiorna();
  return true;
}

for (const [k, l] of SEZIONI) {
  const b = nodo('button', '', l);
  b.type = 'button'; b.dataset.s = k; b.setAttribute('role', 'tab');
  b.addEventListener('click', () => { sezione = k; cercato = $('testo').value = ''; ordine = 'posto'; memoria.scrivi('sezione', k); mostra(); scrollTo(0, 0); });
  $('schede').firstElementChild.append(b);
}
$('testo').addEventListener('input', () => { cercato = $('testo').value; mostra(); });
$('ordine').addEventListener('change', () => { ordine = $('ordine').value; mostra(); });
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
  for (const k of ['codice', 'dati']) memoria.scrivi(k, null);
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
