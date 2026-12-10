if(typeof importScripts==='function')importScripts('portfolio-companion-bg.js');
// Service worker: inoltra gli avvisi portafoglio della pagina Trade Republic all'host locale it.trsort.push,
// che li spedisce al telefono (app TR Segnali). Accetta solo messaggi dalle pagine app.traderepublic.com.
let esterniQueue = Promise.resolve();
let favoritesQueue = Promise.resolve();
function favoritesTransportOwner(sender) {
  if (sender?.id!==chrome.runtime.id || sender.frameId!==0 || !Number.isInteger(sender.tab?.id) || sender.tab.id<0) return null;
  try {
    const url=new URL(sender.url);
    if(url.origin!=='https://app.traderepublic.com' || sender.origin && sender.origin!==url.origin) return null;
    return {extensionId:sender.id,tabId:sender.tab.id,frameId:0,origin:url.origin,documentId:sender.documentId || url.href};
  } catch { return null; }
}
const PUBLICATION_KEY='trsort.desktopPortfolioPublication';
const preferSourceFor=5*60000;
const observationLifetime=15*60000;
let portfolioQueue=Promise.resolve();
function freshObservation(value,now) {
  return Number.isSafeInteger(value) && value>=1e12 && value<=now && now-value<=observationLifetime;
}
function captureCoverage(raw,now) {
  const source=raw?.source,context=source?.accountContext;
  if(!Array.isArray(raw?.positions) || !source?.portfolioWidgetComplete) return null;
  const contextValid=typeof context==='string' && /^[A-Za-z0-9_-]{16,128}$/.test(context);
  const cashVerified=contextValid && context===raw.cashAccountContext && Number.isFinite(raw.cashEUR) && freshObservation(raw.cashObservedAt,now);
  const quantities=raw.positions.filter(p=>Number.isFinite(p?.quantity) && p.quantity>=0 && freshObservation(p.quantityObservedAt,now));
  const complete=cashVerified && quantities.length===raw.positions.length;
  // Expiry follows the actual observations even if the same source is resent.
  const qualityAt=Math.min(source.collectedAt,...quantities.map(p=>p.quantityObservedAt),cashVerified?raw.cashObservedAt:Infinity);
  return {complete,observedAt:source.collectedAt,qualityAt,positions:raw.positions.length,quantityCount:quantities.length,cashVerified};
}
async function permitPublication(incoming,sender,now) {
  if(!incoming || typeof incoming.complete!=='boolean' || !Number.isSafeInteger(incoming.positions) || incoming.positions<0 || incoming.positions>500 ||
     !freshObservation(incoming.observedAt,now))return {allow:false,pushStatus:'source_expired'};
  const state=await chrome.storage.session.get([COMPANION_KEY,PUBLICATION_KEY]);
  const marked=visitKind(sender.url)==='marked';
  if(marked && state[COMPANION_KEY]!==sender.tab.id)return {allow:false,pushStatus:'unmanaged_companion'};
  const current={...incoming,managed:marked,tabId:sender.tab.id};
  const prior=state[PUBLICATION_KEY];
 const retainingComplete=prior?.complete && !current.complete;
 // Keep the original complete acquisition until its oldest genuine cash,
 // quantity, or portfolio observation expires. A resend cannot renew it.
 const nextAt=prior?.qualityAt+(retainingComplete?observationLifetime+1:preferSourceFor);
  if(prior && incoming.observedAt<prior.observedAt)return {allow:false,pushStatus:'older_source'};
  if(prior && nextAt>now) {
    const completeHeld=prior.complete && (!current.complete ||
      (prior.managed && state[COMPANION_KEY]===prior.tabId && !current.managed));
    const knownCoverage=Number.isSafeInteger(current.quantityCount) && typeof current.cashVerified==='boolean';
    const partialHeld=!prior.complete && !current.complete && knownCoverage &&
      current.quantityCount+Number(current.cashVerified)<prior.quantityCount+Number(prior.cashVerified);
    if(completeHeld || partialHeld)return {allow:false,pushStatus:'richer_source_retained',nextAt};
  }
  return {allow:true,meta:current};
}
async function publishPortfolio(msg,sender) {
  const now=Date.now(),raw=msg.mobilePortfolio;
  const quality=raw?captureCoverage(raw,now):msg;
  const {meta,...verdict}=await permitPublication(quality,sender,now);
  if(!raw || !verdict.allow)return {...verdict,stored:false};
  const result=await new Promise(resolve=>chrome.runtime.sendNativeMessage('it.trsort.push',{mobilePortfolio:raw},r=>{
    const error=chrome.runtime.lastError;
    resolve(error?{ok:false,err:error.message}:r || {ok:false,err:'nessuna risposta'});
  }));
  if(result.stored===true)await chrome.storage.session.set({[PUBLICATION_KEY]:meta});
  return result;
}
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.favoritesObserved) {
    const owner=favoritesTransportOwner(sender);
    if(!owner){reply({ok:false,err:'favorites_sender_rejected'});return false;}
    const raw=msg.favoritesObserved;
    if(!raw || typeof raw!=='object' || new TextEncoder().encode(JSON.stringify(raw)).length>749000){reply({ok:false,err:'favorites_frame_too_large'});return false;}
    // Ownership is supplied by Chrome's sender, never accepted from the page.
    const payload={};for(const key of ['id','phase','expectedBytes','expectedChunks','expectedRows','expectedMembers','sha256','index','data','chunks','status','observedAt','reason'])if(Object.hasOwn(raw,key))payload[key]=raw[key];
    payload.owner=owner;
    const run=()=>new Promise(resolve=>{
      try{chrome.runtime.sendNativeMessage('it.trsort.push',{favoritesObserved:payload},r=>{
        const e=chrome.runtime.lastError;resolve(e?{ok:false,err:e.message}:r||{ok:false,err:'favorites_native_no_response'});
      });}catch{resolve({ok:false,err:'favorites_native_unavailable'});}
    });
    const pending=favoritesQueue.then(run);favoritesQueue=pending.catch(()=>{});
    pending.then(reply,()=>reply({ok:false,err:'favorites_transport_failed'}));return true;
  }
  if(msg?.type==='desktopPortfolioScopeEnded'){
    if(sender?.id!==chrome.runtime.id || !['login','board','marked'].includes(visitKind(sender.url)) ||
      sender.frameId!==0 || !Number.isInteger(sender.tab?.id))return false;
    const clear=portfolioQueue.then(async()=>{
      const state=await chrome.storage.session.get(PUBLICATION_KEY);
      // Only the tab that published the prior proof may release it. The
      // historical snapshot keeps its own time; no data are inherited.
      if(state[PUBLICATION_KEY]?.tabId===sender.tab.id)await chrome.storage.session.remove(PUBLICATION_KEY);
    });
    portfolioQueue=clear.catch(()=>{});
    clear.then(()=>reply({ok:true}),()=>reply({ok:false}));return true;
  }
  // Isolated, read-only capture of the visible portfolio; no page-world message bridge.
  if(msg?.mobilePortfolio?.kind==='tr-portfolio-dom-v1' || msg?.type==='desktopPortfolioPublication') {
    if(sender?.id!==chrome.runtime.id || !boardURL(sender.url) || sender.frameId!==0 || !Number.isInteger(sender.tab?.id))return false;
    if(msg.mobilePortfolio && JSON.stringify(msg.mobilePortfolio).length>200000){reply({ok:false,err:'cattura troppo grande'});return false;}
    const run=()=>publishPortfolio(msg,sender);
    const pending=portfolioQueue.then(run);
    portfolioQueue=pending.catch(()=>{});
    pending.then(reply,error=>reply({ok:false,allow:false,err:String(error?.message || error)}));
    return true;
  }
  // verifica automatica dell'app (ogni 30 minuti): all'host locale, che scrive il log e avvisa se ci sono errori
  if (msg && typeof msg.stato === 'string' && sender && String(sender.url || '').startsWith('https://app.traderepublic.com/')) {
    chrome.runtime.sendNativeMessage('it.trsort.push', { stato: msg.stato.slice(0, 200) }, (r) => { const e = chrome.runtime.lastError; reply(e ? { ok: false, err: e.message } : r || { ok: false, err: 'nessuna risposta' }); });
    return true;
  }
  if (msg && msg.test && sender && String(sender.url || '').startsWith('https://app.traderepublic.com/')) {
    chrome.runtime.sendNativeMessage('it.trsort.push', { test: msg.test }, (r) => { const e = chrome.runtime.lastError; reply(e ? { ok: false, err: e.message } : r || { ok: false }); });
    return true;
  }
  // dati esterni validati (obiettivi, revisioni, notizie) scaricati dal PC: richieste e lettura (utente 8/12/2026 sera)
  if (msg && msg.esterni && sender && String(sender.url || '').startsWith('https://app.traderepublic.com/')) {
    const run = () => new Promise((done) => {
      try {
        chrome.runtime.sendNativeMessage('it.trsort.push', { esterni: msg.esterni }, (r) => {
          const e = chrome.runtime.lastError;
          try { reply(e ? { ok: false, err: e.message } : r || { ok: false, err: 'nessuna risposta' }); } finally { done(); }
        });
      } catch (e) { try { reply({ ok: false, err: e.message }); } finally { done(); } }
    });
    esterniQueue = esterniQueue.then(run, run);
    return true;
  }
  // registro prezzi TR e classifiche «Rialzi recenti»: file sul PC (cartelle prezzi e variazioni)
  if (msg && msg.prezzi && sender && String(sender.url || '').startsWith('https://app.traderepublic.com/')) {
    chrome.runtime.sendNativeMessage('it.trsort.push', { prezzi: msg.prezzi }, (r) => { const e = chrome.runtime.lastError; reply(e ? { ok: false, err: e.message } : r || { ok: false }); });
    return true;
  }
  if (msg && msg.dati && sender && String(sender.url || '').startsWith('https://app.traderepublic.com/')) {
    chrome.runtime.sendNativeMessage('it.trsort.push', { dati: msg.dati }, (r) => { const e = chrome.runtime.lastError; reply(e ? { ok: false, err: e.message } : r || { ok: false }); });
    return true;
  }
  if (!msg || !msg.push || !sender || !String(sender.url || '').startsWith('https://app.traderepublic.com/')) return false;
  const p = msg.push;
  if (typeof p.title !== 'string' || typeof p.body !== 'string') return false;
  chrome.runtime.sendNativeMessage('it.trsort.push', { title: p.title.slice(0, 120), body: p.body.slice(0, 2300), tag: String(p.tag || 'tr-portafoglio').slice(0, 60) }, (r) => {
    const e = chrome.runtime.lastError;
    reply(e ? { ok: false, err: e.message } : r || { ok: false, err: 'nessuna risposta' });
  });
  return true;
});

