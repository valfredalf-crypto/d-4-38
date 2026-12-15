// Artefatti IBKR: mostra sul telefono le quattro classifiche del pannello TrendSpider, lette dal PC dell'utente.
// Qui c'è solo il codice: l'indirizzo del PC e la chiave arrivano dal codice QR e restano su questo telefono.
'use strict';
const CODICE = /^([a-z0-9][a-z0-9-]{2,62})\.([0-9a-f]{64})$/;
const SEZIONI = [['etf', 'ETF'], ['azioni', 'Azioni'], ['portafoglio', 'Portafoglio'], ['cripto', 'Cripto']];
const NOMI = { 'Netto 1m': 'Netto a 1 mese', 'Netto 1a': 'Netto a 1 anno', 'Netto 3a': 'Netto a 3 anni', 'Volat.': 'Volatilità', '1 su 10 sotto': '1 caso su 10 sotto' };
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
      && s.variazioni.every((v) => Array.isArray(v) && v.length === 4 && v.every(testo));
  });
}

let codice = null, dati = null, letto = 0, errore = null, sezione = 'etf', inCorso = null;

function segno(v) { return v.startsWith('−') ? 'giu' : v.startsWith('+') ? 'su' : ''; }
function voce(dl, nome, valore, classe, sotto) {
  const d = nodo('div'), dd = nodo('dd', classe, valore);
  if (sotto) dd.append(nodo('small', '', sotto));
  d.append(nodo('dt', '', nome), dd);
  dl.append(d);
}
function riga(s, r, k) {
  const li = nodo('li'), testa = nodo('div', 'nome'), stime = nodo('dl', 'stime'), variazioni = nodo('dl', 'var');
  const m = r[0].match(/^(\d+)\. (.*)$/);
  testa.append(nodo('span', 'n', m ? m[1] : ''), nodo('b', '', m ? m[2] : r[0]));
  for (let i = 1; i < r.length; i++) {
    const c = s.colonne[i];
    if (c === 'Punti') { const p = nodo('span', 'punti'); p.append(nodo('strong', '', r[i]), ' punti'); testa.append(p); continue; }
    const prob = s.colonne[i + 1] === 'Prob.' ? r[i + 1] : null;
    voce(stime, NOMI[c] ?? c, r[i], c === 'Volat.' ? '' : segno(r[i]), prob && `probabilità ${prob}`);
    if (prob) i++;
  }
  PERIODI.forEach((p, i) => voce(variazioni, p, s.variazioni[k][i], segno(s.variazioni[k][i])));
  li.append(testa, stime, variazioni);
  return li;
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
  $('righe').replaceChildren(...s.righe.map((r, k) => riga(s, r, k)));
  $('note').textContent = `${s.nota}. ${s.notaVariazioni}.${sezione === 'portafoglio' ? ' «1 caso su 10 sotto»: a 3 anni, nel decimo peggiore dei casi simulati il risultato sta sotto questo valore.' : ''} n.d. = dato non disponibile.`;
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
  b.addEventListener('click', () => { sezione = k; memoria.scrivi('sezione', k); mostra(); });
  $('schede').firstElementChild.append(b);
}
$('aggiorna').addEventListener('click', aggiorna);
$('salva').addEventListener('click', () => { $('esito').textContent = collega($('codice').value) ? '' : 'Codice non valido: copialo per intero.'; if (codice) $('codice').value = ''; });
$('incolla').addEventListener('click', async () => {
  try { $('codice').value = await navigator.clipboard.readText(); $('salva').click(); } catch { $('esito').textContent = 'Tieni premuto nel riquadro e scegli Incolla.'; }
});
$('copia').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(codice); $('copiato').textContent = 'Copiato.'; } catch { $('copiato').textContent = 'Copia non riuscita.'; }
});
$('scollega').addEventListener('click', () => {
  codice = dati = errore = null;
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
