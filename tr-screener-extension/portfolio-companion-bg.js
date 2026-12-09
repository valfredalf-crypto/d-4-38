// The companion stays in the same Chrome profile as the desktop brokerage app.
const TR_ORIGIN = 'https://app.traderepublic.com';
const COMPANION_KEY = 'trsort.desktopPortfolioTab';
let pendingCompanion;
const reportedPhases = new Map();
function recordPhase(role, phase) {
  const prior = reportedPhases.get(role);
  const at = Date.now();
  if (prior?.phase === phase && at - prior.at < 300000) return;
  reportedPhases.set(role,{phase,at});
  try { chrome.runtime.sendNativeMessage('it.trsort.push',{mobileCompanion:{role,phase}},()=>{void chrome.runtime.lastError;}); } catch {}
}
async function markedTab(tab) {
  if (!tab || tab.discarded || tab.frozen) return false;
  let timer;
  try {
    const timeout = new Promise(resolve=>{timer=setTimeout(()=>resolve(null),500);});
    const reply=await Promise.race([chrome.tabs.sendMessage(tab.id,{type:'identifyDesktopPortfolio'}),timeout]);
    return reply?.marked===true;
  } catch { return false; }
  finally { if(timer)clearTimeout(timer); }
}
function boardURL(value) {
  try {
    const url = new URL(value);
    if (url.origin !== TR_ORIGIN || !/^\/boards\/[0-9a-f-]{36}\/?$/i.test(url.pathname)) return null;
    return url.origin + url.pathname + '?tr-segnali-sync=1';
  } catch { return null; }
}
async function desktopPortfolioTab(sourceTab, url) {
  const saved = (await chrome.storage.session.get(COMPANION_KEY))[COMPANION_KEY];
  let tab;
  if(Number.isInteger(saved)){
    try{
      const prior=await chrome.tabs.get(saved);
      if(prior.status==='loading' || prior.frozen || prior.discarded || await markedTab(prior))tab=prior;
    }catch{}
  }
  if(!tab){
    const sameProfile=(await chrome.tabs.query({})).filter(t=>t.id!==sourceTab.id && t.incognito===sourceTab.incognito);
    const replies=await Promise.all(sameProfile.map(async t=>await markedTab(t)?t:null));
    tab=replies.find(Boolean);
  }
  if (!tab) {
    // A standalone app window may have no tab strip. Use an ordinary Chrome
    // window without selecting the new tab or replacing the user's screener.
    const windows = await chrome.windows.getAll({windowTypes:['normal']});
    const others=windows.filter(w=>w.id!==sourceTab.windowId && w.incognito===sourceTab.incognito);
    for(const win of others){
      try { tab=await chrome.tabs.create({windowId:win.id,url,active:false}); } catch { continue; }
      if(Number.isInteger(tab?.id))break;
    }
    if(!tab){
      // Some installed PWAs are reported as "normal". Their single-tab
      // window cannot reliably host a passive tab alongside the screener.
      const created=await chrome.windows.create({url,type:'normal',state:'minimized',focused:false,incognito:sourceTab.incognito});
      tab=created.tabs?.[0] || (await chrome.tabs.query({windowId:created.id}))[0];
    }
    recordPhase('worker','created');
  } else {
    recordPhase('worker','reused');
  }
  if (!Number.isInteger(tab?.id)) throw new Error('Scheda di sincronizzazione assente');
  await chrome.storage.session.set({[COMPANION_KEY]:tab.id});
  return tab.id;
}
chrome.runtime.onMessage.addListener((msg,sender,reply)=>{
  if (!['ensureDesktopPortfolio','isDesktopPortfolio','desktopPortfolioPhase'].includes(msg?.type)) return false;
  const url=boardURL(sender.url);
  if(sender.id!==chrome.runtime.id || !url || sender.frameId!==0 || !Number.isInteger(sender.tab?.id)) return false;
  if(msg.type==='desktopPortfolioPhase'){
    const marked=new URL(sender.url).searchParams.get('tr-segnali-sync')==='1';
    if(marked && ['loaded','waiting_header','opening_investimenti','opening_widget','opening_conto_titoli','portfolio_visible','reconciliation_pending','captured','unmanaged'].includes(msg.phase)){
      recordPhase('companion',msg.phase);
    }
    reply({ok:marked});return false;
  }
  if(msg.type==='isDesktopPortfolio'){
    (async()=>{
      const saved=(await chrome.storage.session.get(COMPANION_KEY))[COMPANION_KEY];
      const marked=new URL(sender.url).searchParams.get('tr-segnali-sync')==='1';
      // Restore only the explicitly marked passive tab after Chrome restarts.
      if(marked && saved==null)await chrome.storage.session.set({[COMPANION_KEY]:sender.tab.id});
      return marked && (saved==null || saved===sender.tab.id);
    })().then(managed=>reply({managed}),()=>reply({managed:false}));
  }else{
    if(new URL(sender.url).searchParams.has('tr-segnali-sync')){reply({ok:false});return false;}
    recordPhase('board','requested');
    if(!pendingCompanion)pendingCompanion=desktopPortfolioTab(sender.tab,url).catch(error=>{recordPhase('worker','create_failed');throw error;}).finally(()=>{pendingCompanion=null;});
    pendingCompanion.then(()=>reply({ok:true}),()=>reply({ok:false}));
  }
  return true;
});
chrome.tabs.onRemoved.addListener(async id=>{
  if((await chrome.storage.session.get(COMPANION_KEY))[COMPANION_KEY]===id)await chrome.storage.session.remove(COMPANION_KEY);
});
