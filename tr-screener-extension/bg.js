// Service worker: inoltra gli avvisi portafoglio della pagina Trade Republic all'host locale it.trsort.push,
// che li spedisce al telefono (app TR Segnali). Accetta solo messaggi dalle pagine app.traderepublic.com.
let esterniQueue = Promise.resolve();
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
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

