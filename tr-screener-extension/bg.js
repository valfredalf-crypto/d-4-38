// Service worker: inoltra gli avvisi portafoglio della pagina Trade Republic all'host locale it.trsort.push,
// che li spedisce al telefono (app TR Segnali). Accetta solo messaggi dalle pagine app.traderepublic.com.
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!msg || !msg.push || !sender || !String(sender.url || '').startsWith('https://app.traderepublic.com/')) return false;
  const p = msg.push;
  if (typeof p.title !== 'string' || typeof p.body !== 'string') return false;
  chrome.runtime.sendNativeMessage('it.trsort.push', { title: p.title.slice(0, 120), body: p.body.slice(0, 1800), tag: String(p.tag || 'tr-portafoglio').slice(0, 60) }, (r) => {
    const e = chrome.runtime.lastError;
    reply(e ? { ok: false, err: e.message } : r || { ok: false, err: 'nessuna risposta' });
  });
  return true;
});
