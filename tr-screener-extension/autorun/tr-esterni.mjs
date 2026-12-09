// DATI ESTERNI PER IL RIALZO ATTESO (utente 8/12/2026: «i rialzi attesi li devi prendere anche esternamente a Trade
// Republic ... prendi le notizie da più fonti riproducibili e validate»).
// Per ogni azione (ISIN) scarica, da fonti pubbliche e gratuite:
//  - Yahoo Finance: simbolo, obiettivo degli analisti (media/mediana/max/min, quanti), giudizi (andamento 0/-1/-2/-3 mesi),
//    stime di utile e loro REVISIONI (ora / 7 / 30 / 60 / 90 giorni fa, revisioni su e giu a 7 e 30 giorni), utile atteso
//    e passato (per scoprire utili una tantum), data della prossima trimestrale, cambi di giudizio degli ultimi 90 giorni
//  - Nasdaq (solo USA): secondo obiettivo e giudizi, per validare quello di Yahoo
//  - notizie: Yahoo Finance (solo quelle collegate al titolo) + Google News (per nome) + SEC EDGAR (USA, documenti ufficiali)
// Le notizie si classificano con regole fisse (nessun modello che cambia): un fatto negativo o positivo e CONFERMATO solo se
// lo riportano almeno 2 testate diverse, oppure se e un documento ufficiale SEC. Le indiscrezioni restano tali.
// Uscita: esterni.json (ultimo dato per ISIN) e esterni-storico\AAAA-MM-GG.json (fotografia del giorno: stessi dati =
// stesso calcolo, riproducibile). Solo su questo PC: niente repo, niente Drive.
// Avvio: dall'host locale (tr-push-host.mjs) quando l'estensione chiede dati e quelli presenti sono vecchi.
//   node tr-esterni.mjs [ISIN,ISIN,...]   (senza argomenti: legge esterni-richieste.json)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const F = (n) => path.join(dir, n);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const SEC_UA = 'TRScreener/1.0 contact@example.com'; // la SEC chiede un contatto: generico, nessun dato personale
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const v = (x) => (x && typeof x === 'object' ? (typeof x.raw === 'number' ? x.raw : null) : typeof x === 'number' ? x : null);
const log = (t) => { try { fs.appendFileSync(F('esterni.log'), new Date().toISOString() + ' ' + t + '\n'); } catch (e) { /* disco */ } };
const readJ = (f, d) => { try { return JSON.parse(fs.readFileSync(F(f), 'utf8')); } catch (e) { return d; } };
const writeJ = (f, o) => { const t = F(f + '.tmp'); fs.writeFileSync(t, JSON.stringify(o)); fs.renameSync(t, F(f)); };
const ETA = { dati: 20 * 3600e3, notizie: 3 * 3600e3, mappa: 30 * 86400e3 };

// un solo giro alla volta
const LOCK = F('esterni.lock');
try { const l = fs.statSync(LOCK); if (Date.now() - l.mtimeMs < 3 * 3600e3) { console.log('gia in corso'); process.exit(0); } } catch (e) { /* nessun giro */ }
fs.writeFileSync(LOCK, String(process.pid));
const fine = () => { try { fs.unlinkSync(LOCK); } catch (e) { /* gia tolto */ } };
process.on('exit', fine);

// ---------- Yahoo: cookie + crumb ----------
let Y = null;
async function ySession() {
  const r = await fetch('https://fc.yahoo.com/', { headers: { 'User-Agent': UA }, redirect: 'manual' });
  const cookie = r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const crumb = await (await fetch('https://query2.finance.yahoo.com/v1/test/getcrumb', { headers: { 'User-Agent': UA, cookie } })).text();
  if (!crumb || crumb.includes('<') || crumb.length > 40) throw new Error('crumb Yahoo non ottenuto');
  return (Y = { cookie, crumb, t: Date.now() });
}
async function getJ(url, opt = {}, prova = 2) {
  for (let i = 0; ; i++) {
    let r;
    try { r = await fetch(url, { ...opt, signal: AbortSignal.timeout(20000) }); } catch (e) { if (i < prova) { await sleep(2000 * (i + 1)); continue; } throw e; }
    if (r.status === 429 && i < prova) { await sleep(30000); continue; }
    if (r.status >= 500 && i < prova) { await sleep(3000); continue; }
    return r;
  }
}
async function yget(url) {
  if (!Y || Date.now() - Y.t > 4 * 3600e3) await ySession();
  let r = await getJ(url + (url.includes('?') ? '&' : '?') + 'crumb=' + encodeURIComponent(Y.crumb), { headers: { 'User-Agent': UA, cookie: Y.cookie } });
  if (r.status === 401 || r.status === 403) { await ySession(); r = await getJ(url + (url.includes('?') ? '&' : '?') + 'crumb=' + encodeURIComponent(Y.crumb), { headers: { 'User-Agent': UA, cookie: Y.cookie } }); }
  if (!r.ok) throw new Error('Yahoo HTTP ' + r.status);
  return r.json();
}

// ---------- ISIN -> simbolo (Yahoo; se manca OpenFIGI) ----------
const SUFF = { FP: '.PA', IM: '.MI', GR: '.DE', GY: '.DE', JT: '.T', HK: '.HK', LN: '.L', NA: '.AS', SM: '.MC', SW: '.SW', SE: '.SW', BB: '.BR', AV: '.VI', DC: '.CO', FH: '.HE', NO: '.OL', SS: '.ST', PL: '.LS', ID: '.IR', CN: '.TO', AT: '.AX', US: '', UN: '', UW: '', UQ: '' };
async function cercaYahoo(q) {
  const r = await getJ(`https://query2.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=6&newsCount=12&enableFuzzyQuery=false`, { headers: { 'User-Agent': UA } });
  if (!r.ok) throw new Error('ricerca Yahoo HTTP ' + r.status);
  return r.json();
}
async function simbolo(isin, mappa) {
  const m = mappa[isin];
  if (m && Date.now() - m.t < (m.s ? ETA.mappa : 7 * 86400e3)) return m; // non trovato: nuova ricerca dopo 7 giorni
  let out = null, risposto = false; // almeno una ricerca ha risposto davvero (non solo errori di rete)
  try {
    const j = await cercaYahoo(isin); risposto = true;
    const q = (j.quotes || []).find((x) => x.quoteType === 'EQUITY') || null;
    if (q && q.symbol) out = { s: q.symbol, nome: q.longname || q.shortname || '', ex: q.exchange || '', fonte: 'Yahoo', t: Date.now() };
  } catch (e) { /* prova OpenFIGI */ }
  if (!out) {
    try {
      const r = await getJ('https://api.openfigi.com/v3/mapping', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify([{ idType: 'ID_ISIN', idValue: isin }]) });
      if (!r.ok) throw new Error('OpenFIGI HTTP ' + r.status);
      const d = ((await r.json())[0] || {}).data || []; risposto = true;
      const c = d.find((x) => x.securityType === 'Common Stock' && SUFF[x.exchCode] !== undefined) || d.find((x) => SUFF[x.exchCode] !== undefined);
      if (c) out = { s: c.ticker.replace(/\//g, '-') + SUFF[c.exchCode], nome: c.name || '', ex: c.exchCode, fonte: 'OpenFIGI', t: Date.now() };
    } catch (e) { /* nessuna mappa */ }
  }
  if (!out && !risposto) throw new Error('ricerca del simbolo fallita (rete)'); // si riprova al giro dopo, non fra 7 giorni
  if (!out) out = { s: null, t: Date.now(), fonte: 'non trovato' };
  mappa[isin] = out;
  return out;
}

// ---------- notizie: classificazione con regole fisse ----------
const NEG = [
  ['declassato', /\bdowngrad|\bcut to (sell|underperform|neutral|hold)|declassat|bocciat/i],
  ['obiettivo tagliato', /\b(cuts?|lowers?|slash(es)?|reduces?)\b[^.]{0,40}\b(price )?target|target[^.]{0,20}\b(cut|lowered)|taglia[^.]{0,30}(target|prezzo obiettivo)|abbassa[^.]{0,30}(target|obiettivo)/i],
  ['previsioni tagliate', /\b(cuts?|lowers?|slash(es)?|withdraws?|pulls?)\b[^.]{0,30}\b(guidance|outlook|forecast)|profit warning|guidance (cut|miss)|rivede al ribasso|taglia[^.]{0,30}(stime|guidance|previsioni)/i],
  ['conti sotto le attese', /\bmiss(es|ed)?\b[^.]{0,30}\b(estimates|expectations|forecasts?)|below (estimates|expectations)|disappoint|sotto (le )?(attese|stime)|delude/i],
  ['bocciatura regolatoria', /\b(fda|ema|aifa)\b[^.]{0,40}\b(rejects?|rejection|crl|complete response)|complete response letter|bocciat[^.]{0,20}(fda|ema|aifa)/i],
  ['avviso di borsa', /\b(nasdaq|nyse)\b[^.]{0,20}\b(notice|deficiency)|delayed[^.]{0,30}(10-[qk]|filing)|delisting (notice|warning)|faces delisting|non-?compliance notice/i],
  ['indagine o causa', /\b(investigation|probe|subpoena|lawsuit|sued|charges|fraud|indictment)\b|\bantitrust\b[^.]{0,30}\b(probe|investigat|lawsuit|fine|charges|sues)|\bindagin|inchiest|sequestr|\bfrode\b|denunci/i],
  ['diluizione', /\b(stock|share|equity|common) offering|public offering of (common )?(stock|shares)|\bdilut|at-the-market|registered direct|equity (raise|lifeline)|aumento di capitale/i],
  ['vendita di un grande azionista', /secondary (public )?offering|selling (stock|share)holders?|\bblock (sale|trade)|accelerated bookbuild|offerta secondaria|cessione di (un )?pacchetto|collocamento accelerato/i],
  ['insolvenza', /\bbankrupt|chapter (7|11|15)\b|\binsolven|insolvenzverfahren|receivership|\bliquidation\b|fallimento|concordato preventivo|amministrazione straordinaria/i],
  ['attacco di uno short seller', /short[- ]sell(er|ing) (report|attack|alleg)|\bshort report\b|hindenburg|muddy waters|grizzly research|fuzzy panda|spruce point|culper|kerrisdale|iceberg research/i],
  ['dirigenti in uscita', /\b(ceo|cfo|chief executive|chief financial)\b[^.]{0,40}\b(resigns?|steps? down|departs?|ousted|fired|exit)|dimission|lascia l'incarico/i],
  ['crollo', /\b(plunge|plummet|tumble|sink|slump|crash|nosedive|tank)(s|ed|ing)?\b|\bshares? (fall|drop)\w* \d|crolla|affonda|tonfo|scivola/i],
  ['problemi operativi', /\brecall\b|\bhalt(s|ed)?\b|warning letter|going concern|\bdefaults? on\b|restat|richiamo/i],
  ['vendite dei dirigenti', /insider[^.]{0,30}\b(sell|sold|sale)|\b(ceo|cfo|director|executive|chairman|founder)\b[^.]{0,30}\b(sells?|sold|dumps?|unloads?)\b[^.]{0,30}\b(shares|stock|stake)/i]
];
const POS = [
  ['promosso', /\bupgrad(e|es|ed)\b[^.]{0,40}\b(to|at)\b|\braised to (buy|outperform|overweight)|promoss/i],
  ['obiettivo alzato', /\b(raises?|lifts?|boosts?|hikes?|ups)\b[^.]{0,40}\b(price )?target|alza[^.]{0,30}(target|prezzo obiettivo)/i],
  ['previsioni alzate', /\b(raises?|lifts?|boosts?|upgrades?)\b[^.]{0,30}\b(guidance|outlook|forecast|profits?|earnings)|alza[^.]{0,30}(stime|guidance|previsioni)/i],
  ['conti sopra le attese', /\b(beats?|tops?|surpass(es)?|exceeds?)\b[^.]{0,30}\b(estimates|expectations|forecasts?)|above (estimates|expectations)|sopra (le )?(attese|stime)|batte le (attese|stime)/i],
  ['riacquisto di azioni', /\b(share|stock|equity)s? (buyback|repurchase)|\b(buyback|repurchase) (plan|program|programme|authori[sz]ation)|riacquisto di azioni|buy-?back of (up to )?[\$€£]/i],
  ['offerta di acquisto', /\b(to be acquired|takeover bid|tender offer|agrees? to (be )?acquire)|\bopa\b|offerta pubblica di acquisto/i],
  ['approvazione o contratto', /\bfda approv|\bapproval\b|\bwins?\b[^.]{0,30}\bcontract|awarded|commessa|approvazione/i]
];
// pubblicita degli studi legali americani («investors who lost money ... class action deadline»): non sono fatti nuovi
const SPAM = /\b(investors? (who|that) (lost|suffered)|shareholders? (who|that) (lost|suffered)|reminds? (investors|shareholders)|lead plaintiff|class action (lawsuit )?(filed|deadline|reminder)|securities fraud lawsuit|rosen law|pomerantz|levi ?& ?korsinsky|bragar|faruqi|glancy|kessler topaz|bronstein|schall law|gross law|portnoy|hagens berman|robbins geller|bernstein liebhard|kirby mcinerney|block & leviton|investigation (on behalf|announced by)|encourages? (investors|shareholders)|securities alert|investor (notice|alert)|shareholder alert|investors? (with|who had) (substantial )?losses|may seek to lead|law firm|investigation:|contact the firm)/i;
const RUM = /\brumou?r|reportedly|people familiar|sources (say|said)|in talks|said to (be|consider)|explor(es|ing)[^.]{0,20}\b(sale|options)|indiscrezion|secondo (fonti|indiscrezioni)|voci di/i;
const R0 = '\\b';
function classifica(title) {
  if (SPAM.test(title)) return { neg: [], pos: [], rum: false, spam: true };
  // cause chiuse, archiviate o vinte e via libera delle autorita: non sono notizie negative
  const chiusa = /\bsettle(s|d|ment)?\b|\bdismiss(ed|es|al)\b|\bwins? (lawsuit|case|appeal)|\bdrops? (the |its )?(lawsuit|suit|case|charges)|\bcleared\b|\bclears\b|\bapprov|via libera|\bok d|archiviat|assolt|not (been )?(charged|named|accused)|no wrongdoing|acquitt|prosciolt|non indagat/i.test(title);
  // titoli che non sono notizie: riepiloghi, domande, schede enciclopediche, commenti automatici di valutazione
  if (/^(weekly recap|recap|week in review)|\bshould know\b|could be \d+% (under|over)valued|investment case|\| history|company profile|stock price, news, quote|fairly valued|^top \d+\b|may look (reasonable|cheap|expensive)|12[- \u2011]?month price target|implies \d+(\.\d+)?% (upside|downside)|(average|consensus|mean) (analyst )?(price )?target|\?\s*$/i.test(title)) return { neg: [], pos: [], rum: false, rif: true };
  const guida = /\b(guidance|outlook|forecast|previsioni)\b|\b(target|stime) 20\d\d\b|\b20\d\d (earnings |profit |eps )?(target|goal)s?\b|\b(earnings|profit) (target|goal)s?\b/i.test(title);
  const GW = R0 + '(guidance|outlook|forecast|previsioni|(earnings|profit|eps) (target|goal)s?|(target|stime) 20\\d\\d|20\\d\\d (earnings |profit |eps )?(target|goal)s?)', MW = R0 + '(miss(es|ed)?|disappoint\\w*|below|weak(er)?|delud\\w*|sotto)';
  const guidaGiu = guida && (new RegExp(GW + '[^.,;]{0,35}' + MW, 'i').test(title) || new RegExp(MW + '(\\s+[a-z0-9-]+){0,2}\\s+' + GW, 'i').test(title));
  const credito = /\b(moody'?s|s&p global ratings|fitch|dbrs)\b|\b(baa\d|aa\d|investment grade|credit rating)\b/i.test(title);
  const mantiene = /\b(maintains?|keeps?|reiterates?|confirms?|conferma)\b/i.test(title);
  const neg = NEG.filter(([c, re]) => {
    if (!re.test(title)) return false;
    if (c === 'indagine o causa' && chiusa) return false;
    if (c === 'conti sotto le attese' && guidaGiu) return false; // e la guidance, non il trimestre: va in "previsioni tagliate"
    if (c === 'previsioni tagliate' && /\banalysts?\b|fair value|estimates? (cut|lowered) by/i.test(title)) return false; // stime degli analisti, non della societa
    if (c === 'crollo' && /\b(bounce|rebound|recover|rall(y|ie)|jump|soar|surge|rimbalz|recuper)\w*/i.test(title)) return false;
    if (c === 'crollo') { const p = title.match(/(\d+(?:[.,]\d+)?)\s?%/); if (p && parseFloat(p[1].replace(',', '.')) < 10) return false; }
    if (c === 'declassato' && credito) return false;
    if (c === 'obiettivo tagliato' && mantiene && /\b(buy|outperform|overweight|accumulate|acquistare)\b/i.test(title)) return false; // taglio con giudizio positivo confermato: neutro
    if (c === 'vendite dei dirigenti' && /trading plan|10b5-1|form 144|plans to sell|sell-to-cover|to cover taxes|tax withholding|option exercise/i.test(title)) return false;
    if (c === 'vendite dei dirigenti') { const m = title.match(/\$\s?([\d,.]+)\s?(k|m|million|mln|b|billion)?/i); if (m) { let v = parseFloat(m[1].replace(/,/g, '')); const u = (m[2] || '').toLowerCase(); v *= u === 'k' ? 1e3 : /^m/.test(u) ? 1e6 : /^b/.test(u) ? 1e9 : 1; if (v < 5e6) return false; } }
    return true;
  }).map(([c]) => c);
  if (guidaGiu && !neg.includes('previsioni tagliate')) neg.push('previsioni tagliate');
  const pos = POS.filter(([c, re]) => {
    if (!re.test(title)) return false;
    if (c === 'promosso' && (credito || /\bupgrades?\s+(profit|profits|earnings|outlook|guidance|forecast)/i.test(title))) return false;
    if (c === 'obiettivo alzato' && mantiene && /\b(hold|neutral|sector perform|market perform|equal ?weight|in line)\b/i.test(title)) return false;
    if (c === 'obiettivo alzato' && /\b(sell|underweight|underperform|reduce|strong sell|vendere|sottopesare)\b/i.test(title)) return false;
    if (c === 'riacquisto di azioni' && /royalty|\bnsr\b|\bbonds?\b|\bnotes\b|\bdebt\b|progress|update|transactions? in own shares|complet(e|es|ed)|conclude|tranche|weekly|periodic report|further share buyback purchases|^share buyback in\b|avanzamento|azioni proprie.*(settimana|periodo)/i.test(title)) return false;
    if (c === 'riacquisto di azioni' && /secondary (public )?offering|selling (stock|share)holders?|concurrent (share )?repurchase/i.test(title)) return false;
    return true;
  }).map(([c]) => c);
  // variazioni dell'obiettivo sotto il 5%: nessun fatto
  const vt = title.match(/\bto\s*[\$€£]?\s?([\d.,]+)\s*(?:from|da)\s*[\$€£]?\s?([\d.,]+)/i);
  if (vt) { const a = parseFloat(vt[1].replace(/,/g, '')), b = parseFloat(vt[2].replace(/,/g, '')); if (a > 0 && b > 0 && Math.abs(a / b - 1) < 0.05) { for (const L of [neg, pos]) for (const c of ['obiettivo tagliato', 'obiettivo alzato']) { const i = L.indexOf(c); if (i >= 0) L.splice(i, 1); } } }
  return { neg, pos, rum: RUM.test(title) };
}
const normTit = (s) => String(s || '').toLowerCase().replace(/\s+-\s+[^-]{2,60}$/, '').replace(/[^a-z0-9àèéìòù ]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90);
const normSrc = (s) => String(s || '').toLowerCase().replace(/\b(the|inc|llc|ltd|news|finance|\.com)\b/g, '').replace(/[^a-z0-9]/g, '').slice(0, 30);

async function googleNews(nome, s) {
  const lang = /\.MI$/.test(s) ? ['it', 'IT'] : /\.PA$/.test(s) ? ['fr', 'FR'] : /\.(DE|F)$/.test(s) ? ['de', 'DE'] : /\.MC$/.test(s) ? ['es', 'ES'] : ['en-US', 'US'];
  const q = '"' + String(nome).replace(/,?\s+(Inc\.?|Incorporated|Corporation|Corp\.?|Company|Co\.?|S\.?p\.?A\.?|SpA|S\.?A\.?|SE|AG|N\.?V\.?|plc|PLC|Ltd\.?|Limited|Holdings?|Group)\.?$/i, '').trim() + '" when:14d';
  const r = await getJ(`https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=${lang[0]}&gl=${lang[1]}&ceid=${lang[1]}:${lang[0].split('-')[0]}`, { headers: { 'User-Agent': UA } });
  if (!r.ok) throw new Error('Google News HTTP ' + r.status);
  const x = await r.text();
  const dec = (t) => t.replace(/<!\[CDATA\[|\]\]>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  return [...x.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, 20).map((m) => {
    const src = dec((m[1].match(/<source[^>]*>([^<]*)/) || [])[1] || '');
    let title = dec((m[1].match(/<title>([\s\S]*?)<\/title>/) || [])[1] || '');
    if (src && title.endsWith(' - ' + src)) title = title.slice(0, -(src.length + 3));
    return { t: Date.parse((m[1].match(/<pubDate>([^<]*)/) || [])[1]) || null, src, title, url: (m[1].match(/<link>([^<]*)/) || [])[1] || '', via: 'Google News' };
  }).filter((n) => n.t && n.title);
}
let secMap = null;
async function secFilings(ticker) {
  if (!secMap) { const r = await getJ('https://www.sec.gov/files/company_tickers.json', { headers: { 'User-Agent': SEC_UA } }); secMap = r.ok ? Object.values(await r.json()) : []; }
  const c = secMap.find((x) => x.ticker === ticker); if (!c) return null;
  await sleep(150);
  const r = await getJ(`https://data.sec.gov/submissions/CIK${String(c.cik_str).padStart(10, '0')}.json`, { headers: { 'User-Agent': SEC_UA } });
  if (!r.ok) return null;
  const f = (await r.json()).filings.recent, out = [], da = Date.now() - 30 * 864e5;
  for (let i = 0; i < f.form.length && out.length < 25; i++) {
    const t = Date.parse(f.filingDate[i]); if (!(t >= da)) break;
    if (['8-K', '4', '424B5', '424B3', 'S-3', 'S-1', 'SC 13D', '10-Q', '10-K', 'NT 10-Q', 'NT 10-K'].includes(f.form[i]))
      out.push([t, f.form[i], f.items[i] || '', `https://www.sec.gov/Archives/edgar/data/${c.cik_str}/${f.accessionNumber[i].replace(/-/g, '')}/${f.primaryDocument[i]}`]);
  }
  return out;
}
// fatti confermati: stessa categoria da almeno 2 testate diverse negli ultimi 10 giorni, o documento ufficiale SEC
const STOPN = new Set(['inc', 'corp', 'corporation', 'company', 'co', 'plc', 'ltd', 'limited', 'holding', 'holdings', 'group', 'the', 'and', 'sa', 'ag', 'se', 'nv', 'spa', 'class', 'international', 'technologies', 'technology', 'aktiengesellschaft', 'de', 'la', 'il']);
function chiavi(nome, s) {
  const w = String(nome || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9& ]/g, ' ').split(/\s+/).filter((x) => x.length >= 3 && !STOPN.has(x));
  const k = w.slice(0, 2); const t = String(s || '').split('.')[0];
  // sigla delle prime parole (British American Tobacco -> BAT), cercata come parola intera
  const p = String(nome || '').replace(/[^A-Za-z ]/g, ' ').split(/\s+/).filter((x) => x.length > 1 && !STOPN.has(x.toLowerCase()));
  const sig = p.length >= 3 ? p.slice(0, 3).map((x) => x[0]).join('').toUpperCase() : null;
  const d2 = String(nome || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9& ]/g, ' ').split(/\s+/).filter((x) => x && !STOPN.has(x)).slice(0, 2).join(' ');
  return { k, t: t && t.length >= 2 ? t.toUpperCase() : null, sig, d2 };
}
// il nome (o il ticker) seguito dalla parola di un'altra societa nota: «GE Vernova» non e GE Aerospace
function altra(title, ch) {
  const t = title.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9& ]/g, ' ').replace(/\s+/g, ' ');
  if (ch.d2 && ch.d2.includes(' ') && t.includes(ch.d2)) return false;
  for (const w of [ch.t ? ch.t.toLowerCase() : null, ch.d2 ? ch.d2.split(' ')[0] : null].filter(Boolean)) {
    const re = new RegExp('(^|[^a-z0-9])' + w.replace(/[^a-z0-9]/g, '\\$&') + '\\s+([a-z0-9&]{2,})', 'g'); let m;
    while ((m = re.exec(t))) { const d = w + ' ' + m[2]; if (d !== ch.d2 && ALTRI.has(d)) return true; }
  }
  return false;
}
let ALTRI = new Set();
function parla(title, ch) {
  if (!ch) return true;
  // ticker diverso fra parentesi, es. «Blue Owl Capital Inc. (OWL)» per Blue Owl Capital Corporation (OBDC)
  const tp = [...title.matchAll(/\((?:NYSE|NASDAQ|Nasdaq|NYSEARCA|TSX|LSE|XETRA|ETR)?:?\s?([A-Z]{1,5})(?:\.[A-Z]{1,3})?\)/g)].map((m) => m[1]);
  if (tp.length && ch.t && !tp.includes(ch.t.replace(/-.*/, ''))) return false;
  if (altra(title, ch)) return false;
  if (ch.t && new RegExp('(^|[^A-Za-z0-9])\\$?' + ch.t.replace(/[^A-Z0-9]/g, '\\$&') + '([^A-Za-z0-9]|$)').test(title)) return true;
  if (ch.sig && new RegExp('(^|[^A-Za-z])' + ch.sig + '([^A-Za-z]|$)').test(title)) return true;
  let t = title.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  t = t.replace(/\b(price|stock|share)[- ]targets?\b|\btarget (price|prices)\b|\btargets? (cut|raised|lowered|hike)\b|\bon target\b|\btargeting\b|\btargets\b/g, ' ');
  if (!ch.k.length) return true;
  const ok = ch.k.some((w) => new RegExp('(^|[^a-z0-9])' + w.replace(/[^a-z0-9]/g, '\\$&') + '([^a-z0-9]|$)').test(t));
  return ok;
}
function fatti(news, sec, ch) {
  const da = Date.now() - 10 * 864e5, cat = new Map();
  // data del fatto = primo titolo dell'evento (una notizia vecchia rilanciata non ringiovanisce il fatto)
  const add = (tipo, c, src, t, title) => { const k = tipo + '|' + c; const z = cat.get(k) || { tipo, cat: c, fonti: new Set(), t: Infinity, titoli: [] }; z.fonti.add(src); z.t = Math.min(z.t, t); if (z.titoli.length < 3) z.titoli.push(title); cat.set(k, z); };
  const NOGIORN = /britannica|wikipedia|investopedia|stockanalysis|macrotrends|companiesmarketcap/i;
  for (const n of news) {
    if (!(n.t >= da) || !parla(n.title, ch) || NOGIORN.test(n.src || '')) continue;
    // crollo: il soggetto deve essere la societa (nome prima del verbo), non «Credo Sinks as Marvell launches...»
    if (n.cls.neg.includes('crollo') && ch && ch.k.length) {
      const t = n.title.toLowerCase(), iv = t.search(/plunge|plummet|tumble|sink|slump|crash|nosedive|tank|fall|drop|crolla|affonda|tonfo|scivola/), iw = Math.min(...ch.k.map((w) => { const i = t.indexOf(w); return i < 0 ? 1e9 : i; }), ch.t ? (n.title.indexOf(ch.t) < 0 ? 1e9 : n.title.indexOf(ch.t)) : 1e9);
      if (!(iw < iv)) n.cls = Object.assign({}, n.cls, { neg: n.cls.neg.filter((c) => c !== 'crollo') });
    }
    if (ch && (ch.k.length || ch.t)) {
      const alt = ch.k.map((w) => w.replace(/[^a-z0-9]/g, '\\$&')).concat(ch.t ? [ch.t.toLowerCase().replace(/[^a-z0-9]/g, '\\$&')] : []).join('|'), N = '(?:' + alt + ')';
      const tl = n.title.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      const pos0 = (re) => { const m = tl.search(re); return m < 0 ? 1e9 : m; }, iw = pos0(new RegExp('(^|[^a-z0-9])' + N + '([^a-z0-9]|$)'));
      let neg = n.cls.neg, pos = n.cls.pos;
      if (pos.includes('approvazione o contratto') && /\b(wins?|won|awarded|secures?|lands?|aggiudica)\b/.test(tl) && !(iw < pos0(/\b(wins?|won|awarded|secures?|lands?|aggiudica)\b/))) pos = pos.filter((c) => c !== 'approvazione o contratto');
      if (pos.includes('offerta di acquisto') && !/to be acquired|agrees? to (be )?(sold|acquired)|receives? (an? )?(takeover )?(offer|bid|approach)|target of/.test(tl) && (new RegExp('(bid|offer|approach|proposal|takeover)\\s+(from|by)\\s+(the\\s+)?' + N).test(tl) || new RegExp(N + '[^.]{0,25}\\b(to (acquire|buy)|acquires?\\b|bids? for|offers? to (buy|acquire)|makes? [^.]{0,20}(offer|bid)|sweetens?)').test(tl))) pos = pos.filter((c) => c !== 'offerta di acquisto');
      if (neg.includes('indagine o causa') && new RegExp(N + '[^.]{0,30}\\b(sues|suing|files? (a )?(lawsuit|suit|complaint)|takes? [^.]{0,15} to court|fa causa)').test(tl)) neg = neg.filter((c) => c !== 'indagine o causa');
      n.cls = Object.assign({}, n.cls, { neg, pos });
    }
    for (const c of n.cls.neg) add('neg', c, normSrc(n.src) || n.via, n.t, n.title); for (const c of n.cls.pos) add('pos', c, normSrc(n.src) || n.via, n.t, n.title); }
  // documenti SEC (9/12): 424B3 e S-3 sono programmi di titoli o registrazioni generiche, l'8-K 5.02 copre anche nomine e
  // compensi -> non contano da soli. 424B5 conta come emissione solo per chi ne deposita al massimo 2 al mese (le banche
  // ne depositano decine per le obbligazioni strutturate). Un fatto per tipo, non uno per documento.
  const uff = [], s30 = (sec || []).filter(([t]) => t >= Date.now() - 30 * 864e5), n424 = s30.filter(([, f]) => f === '424B5').length;
  const una = (o) => { if (!uff.some((u) => u.cat === o.cat)) uff.push(o); };
  for (const [t, form, items] of sec || []) {
    if (!(t >= da)) continue;
    if ((form === '424B5' && n424 <= 2) || form === 'S-1') una({ tipo: 'neg', cat: 'diluizione', fonti: ['SEC ' + form], t, titoli: ['Documento SEC ' + form + ' (emissione di azioni)'] });
    if (/^NT 10-[QK]$/.test(form)) una({ tipo: 'neg', cat: 'avviso di borsa', fonti: ['SEC ' + form], t, titoli: ['Documento SEC ' + form + ' (bilancio in ritardo)'] });
    if (form === '8-K' && /\b4\.02\b/.test(items)) una({ tipo: 'neg', cat: 'problemi operativi', fonti: ['SEC 8-K ' + items], t, titoli: ['Documento SEC 8-K, voce 4.02 (bilanci passati non affidabili)'] });
  }
  // la stessa categoria da notizie e da SEC: una voce sola
  for (const u of uff) if (cat.has('neg|' + u.cat)) { const z = cat.get('neg|' + u.cat); z.fonti.add(u.fonti[0]); }
  const conf = [...cat.values()].filter((z) => z.fonti.size >= 2).map((z) => ({ tipo: z.tipo, cat: z.cat, fonti: [...z.fonti].slice(0, 5), n: z.fonti.size, t: z.t, titoli: z.titoli }));
  return conf.concat(uff.filter((u) => !conf.some((c) => c.tipo === u.tipo && c.cat === u.cat))).sort((a, b) => b.t - a.t);
}

// ---------- un ETF (9/12): Yahoo, cercando fra le quotazioni dello stesso ISIN quella con i dati del paniere ----------
async function unoEtf(isin, nomeTR, vecchio, mappa) {
  const out = { isin, etf: 1, nome: nomeTR || '', t: Date.now(), fonti: [] };
  let cand = [];
  const mk = 'E:' + isin, m = mappa[mk];
  if (m && Date.now() - m.t < ETA.mappa && m.s) cand = [m.s];
  else {
    const j = await cercaYahoo(isin);
    cand = (j.quotes || []).filter((x) => x.quoteType === 'ETF' && x.symbol).map((x) => x.symbol).slice(0, 5);
    mappa[mk] = { s: cand[0] || null, t: Date.now(), fonte: cand.length ? 'Yahoo' : 'non trovato' };
  }
  if (!cand.length) return Object.assign(out, { err: 'ETF non trovato su Yahoo', td: Date.now() }); // td: si riprova fra 7 giorni, non a ogni giro
  for (const sym of cand) {
    const qs = ((await yget(`https://query2.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(sym)}?modules=topHoldings,summaryDetail,fundProfile,price`)).quoteSummary || {}).result;
    const q = (qs && qs[0]) || {}, th = q.topHoldings || {}, eh = th.equityHoldings || {}, sd = q.summaryDetail || {}, fp = q.fundProfile || {}, pr = q.price || {};
    const ep = v(eh.priceToEarnings), bp = v(eh.priceToBook);
    // Yahoo da rendimento degli utili e del patrimonio (1/P/E, 1/P/B) del paniere
    const o = { s: sym, cur: pr.currency || null, px: v(pr.regularMarketPrice), pe: ep > 0.005 ? 1 / ep : null, pb: bp > 0.01 ? 1 / bp : null,
      dy: v(sd.yield), ter: v((fp.feesExpensesInvestment || {}).annualReportExpenseRatio),
      hold: (th.holdings || []).slice(0, 10).map((h) => [h.symbol || '', String(h.holdingName || '').slice(0, 40), v(h.holdingPercent)]).filter((h) => h[2] > 0),
      azioni: v(th.stockPosition), sett: (th.sectorWeightings || []).map((z) => Object.entries(z)[0]).map(([k, x]) => [k, v(x)]).filter((z) => z[1] > 0) };
    if (o.pe !== null || o.hold.length) { mappa[mk] = { s: sym, t: Date.now(), fonte: 'Yahoo' }; Object.assign(out, o); break; }
    if (!out.s) Object.assign(out, o);
    await sleep(300);
  }
  out.td = Date.now(); out.fonti.push('Yahoo Finance');
  return out;
}

// ---------- un ISIN ----------
const MODS = 'price,summaryDetail,financialData,defaultKeyStatistics,recommendationTrend,earningsTrend,calendarEvents,upgradeDowngradeHistory';
async function uno(isin, nomeTR, vecchio, mappa) {
  const m = await simbolo(isin, mappa);
  if (!m.s) return { isin, err: 'simbolo non trovato', t: Date.now() };
  const s = m.s, out = { isin, s, nome: m.nome || nomeTR || '', mappa: m.fonte, t: Date.now(), fonti: [] };
  const datiVecchi = vecchio && vecchio.s === s && vecchio.td && Date.now() - vecchio.td < ETA.dati && vecchio.fd !== undefined;
  if (datiVecchi) Object.assign(out, { fd: vecchio.fd, cur: vecchio.cur, px: vecchio.px, tg: vecchio.tg, rec: vecchio.rec, eps: vecchio.eps, ern: vecchio.ern, gr: vecchio.gr, td: vecchio.td, fonti: (vecchio.fonti || []).filter((f) => !/notizie|SEC/.test(f)) });
  else {
    const qs = ((await yget(`https://query2.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(s)}?modules=${MODS}`)).quoteSummary || {}).result;
    const q = (qs && qs[0]) || {};
    const f = q.financialData || {}, k = q.defaultKeyStatistics || {}, pr = q.price || {};
    out.cur = pr.currency || f.financialCurrency || null;
    // fondamentali (seconda fonte rispetto a Trade Republic): stesse unita di TR (rapporti e frazioni)
    const sd = q.summaryDetail || {}, deb = v(f.totalDebt), cas = v(f.totalCash), ebd = v(f.ebitda);
    out.fd = { pe: v(sd.trailingPE), pef: v(sd.forwardPE), pb: v(k.priceToBook), dy: v(sd.dividendYield) !== null ? v(sd.dividendYield) : (v(sd.trailingAnnualDividendYield) !== null ? v(sd.trailingAnnualDividendYield) : (sd.dividendRate === undefined ? null : 0)),
      roe: v(f.returnOnEquity), fcf: v(f.freeCashflow), nde: deb !== null && ebd > 0 ? (deb - (cas || 0)) / ebd : null, beta: v(sd.beta), mc: v(pr.marketCap), fcur: f.financialCurrency || null };
    out.px = v(f.currentPrice) || v(pr.regularMarketPrice);
    out.tg = { y: { mean: v(f.targetMeanPrice), med: v(f.targetMedianPrice), hi: v(f.targetHighPrice), lo: v(f.targetLowPrice), n: v(f.numberOfAnalystOpinions) } };
    out.rec = { mean: v(f.recommendationMean), key: f.recommendationKey || null,
      tr: (q.recommendationTrend?.trend || []).slice(0, 4).map((t) => [t.period, t.strongBuy || 0, t.buy || 0, t.hold || 0, t.sell || 0, t.strongSell || 0]) };
    const per = (p) => { const t = (q.earningsTrend?.trend || []).find((z) => z.period === p); if (!t) return null;
      const e = t.epsTrend || {}, rv = t.epsRevisions || {};
      return { now: v(e.current), d7: v(e['7daysAgo']), d30: v(e['30daysAgo']), d60: v(e['60daysAgo']), d90: v(e['90daysAgo']), n: v(t.earningsEstimate?.numberOfAnalysts),
        up7: v(rv.upLast7days), up30: v(rv.upLast30days), dn7: v(rv.downLast7Days), dn30: v(rv.downLast30days), cr: v(t.growth) }; };
    out.eps = { y0: per('0y'), y1: per('+1y'), fwd: v(k.forwardEps), trail: v(k.trailingEps), fpe: v(k.forwardPE) };
    const ed = (q.calendarEvents?.earnings?.earningsDate || []).map((d) => v(d)).filter(Boolean);
    out.ern = ed.length ? ed[0] * 1000 : null;
    const da = Date.now() - 90 * 864e5;
    out.gr = (q.upgradeDowngradeHistory?.history || []).filter((h) => h.epochGradeDate * 1000 > da).slice(0, 30)
      .map((h) => [h.epochGradeDate * 1000, h.firm, h.fromGrade || '', h.toGrade || '', h.action || '', h.priceTargetAction || '', h.currentPriceTarget || null, h.priorPriceTarget || null]);
    out.td = Date.now();
    out.fonti.push('Yahoo Finance');
    if (!s.includes('.')) {
      try {
        const r = await getJ(`https://api.nasdaq.com/api/analyst/${encodeURIComponent(s)}/targetprice`, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
        const c = r.ok ? ((await r.json()).data || {}).consensusOverview : null;
        if (c && c.priceTarget > 0) { out.tg.nq = { mean: c.priceTarget, hi: c.highPriceTarget, lo: c.lowPriceTarget, buy: c.buy, hold: c.hold, sell: c.sell }; out.fonti.push('Nasdaq'); }
      } catch (e) { /* facoltativo */ }
    }
  }
  // notizie: piu spesso dei dati degli analisti
  const notVecchie = vecchio && vecchio.s === s && vecchio.tn && Date.now() - vecchio.tn < ETA.notizie && vecchio.regole === 4;
  if (notVecchie) Object.assign(out, { news: vecchio.news, fatti: vecchio.fatti, sec: vecchio.sec, tn: vecchio.tn });
  else {
    let news = [];
    try {
      const j = await cercaYahoo(isin);
      news = (j.news || []).filter((n) => (n.relatedTickers || []).includes(s)).map((n) => ({ t: n.providerPublishTime * 1000, src: n.publisher || '', title: n.title || '', url: n.link || '', via: 'Yahoo Finance' }));
    } catch (e) { /* facoltativo */ }
    try { news = news.concat(await googleNews(out.nome || nomeTR || s, s)); } catch (e) { /* facoltativo */ }
    let sec = null;
    if (!s.includes('.')) { try { sec = await secFilings(s); } catch (e) { /* facoltativo */ } }
    const visti = new Set();
    news = news.filter((n) => { const k = normTit(n.title); if (!k || visti.has(k)) return false; visti.add(k); return true; })
      .map((n) => ({ ...n, cls: classifica(n.title) })).sort((a, b) => b.t - a.t);
    const ch = chiavi(out.nome || nomeTR, s);
    out.fatti = fatti(news, sec, ch);
    out.news = news.slice(0, 20).map((n) => [n.t, n.src || n.via, n.title.slice(0, 200), n.cls.neg.concat(n.cls.pos.map((c) => '+' + c)).concat(n.cls.rum ? ['indiscrezione'] : []).concat(n.cls.spam ? ['pubblicita legale'] : []).concat(parla(n.title, ch) ? [] : ['altra societa']).join(','), n.url, n.via]);
    out.regole = 4;
    out.sec = sec;
    out.tn = Date.now();
  }
  out.fonti = [...new Set(out.fonti.concat(out.news && out.news.length ? ['notizie: ' + [...new Set(out.news.map((n) => n[5]))].join(' + ')] : [], out.sec ? ['SEC EDGAR'] : []))];
  return out;
}

// ---------- giro ----------
const arg = (process.argv[2] || '').split(',').filter((x) => /^(E:)?[A-Z]{2}[A-Z0-9]{9}\d$/.test(x)); // E:ISIN = ETF
const ric = readJ('esterni-richieste.json', { isin: {} });
const lista = arg.length ? arg.map((i) => [i.replace(/^E:/, ''), '', 0, i.startsWith('E:') ? 'E' : '']) : Object.entries(ric.isin || {}).map(([i, z]) => [i, z.nome || '', z.pr || 0, z.tipo || '']);
lista.sort((a, b) => b[2] - a[2]); // prima portafoglio e preferiti, poi i primi della classifica, poi il resto
const db = readJ('esterni.json', { t: 0, dati: {} }), mappa = readJ('esterni-mappa.json', {});
ALTRI = new Set(Object.values(db.dati).map((d) => chiavi(d && d.nome, null).d2).filter((d) => d && d.includes(' ')));
const daFare = lista.filter(([i, , , tipo]) => { const o = db.dati[i]; if (o && o.err && /non trovato|HTTP 404/.test(o.err) && Date.now() - (o.te || o.t || o.td || 0) < 7 * 86400e3) return false; /* non trovati su Yahoo: si riprova dopo 7 giorni (errori di rete: al giro dopo) */ if (tipo === 'E') return !o || !o.etf || !o.td || Date.now() - o.td > ETA.dati || o.err; return !o || !o.td || Date.now() - o.td > ETA.dati || o.fd === undefined || !o.tn || Date.now() - o.tn > ETA.notizie || o.regole !== 4 || o.err; });
log('giro: ' + daFare.length + ' da aggiornare su ' + lista.length);
let fatti0 = 0, errori = 0, ultimoSalvo = Date.now();
const salva = () => { db.t = Date.now(); writeJ('esterni.json', db); writeJ('esterni-mappa.json', mappa); try { fs.utimesSync(LOCK, new Date(), new Date()); } catch (e) { /* lock */ } };
let idx = 0;
async function lavoratore() {
  while (idx < daFare.length) {
    const [i, nome, , tipo] = daFare[idx++];
    try { db.dati[i] = tipo === 'E' ? await unoEtf(i, nome, db.dati[i], mappa) : await uno(i, nome, db.dati[i], mappa); fatti0++; }
    catch (e) { errori++; db.dati[i] = Object.assign({}, db.dati[i] || { isin: i }, { err: String(e.message || e).slice(0, 120), te: Date.now() }); }
    await sleep(350);
    if (Date.now() - ultimoSalvo > 60000) { ultimoSalvo = Date.now(); salva(); }
  }
}
try {
  await Promise.all([lavoratore(), lavoratore(), lavoratore()]);
  salva();
  // fotografia del giorno (riproducibilita): l'ultima del giorno vince
  const sd = F('esterni-storico'); fs.mkdirSync(sd, { recursive: true });
  const giorno = new Date().toISOString().slice(0, 10);
  fs.writeFileSync(path.join(sd, giorno + '.json'), JSON.stringify(db));
  log('fine: ' + fatti0 + ' aggiornati, ' + errori + ' errori');
  console.log('aggiornati', fatti0, 'errori', errori, 'totale', Object.keys(db.dati).length);
} catch (e) { log('errore: ' + (e.stack || e)); console.error(e); process.exitCode = 1; }
