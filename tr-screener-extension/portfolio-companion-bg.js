// The companion stays in the same Chrome profile as the desktop brokerage app.
const TR_ORIGIN = 'https://app.traderepublic.com';
const COMPANION_KEY = 'trsort.desktopPortfolioTab';
const LAST_RECOVERY = 'trsort.desktopPortfolioLastRecovery';
let pendingCompanion;
let ownershipQueue = Promise.resolve();
function withOwnership(action) {
  const result = ownershipQueue.then(action);
  ownershipQueue = result.catch(()=>{});
  return result;
}
const reportedPhases = new Map();
function recordPhase(role, phase, shape) {
  const prior = reportedPhases.get(role);
  const at = Date.now();
  const signature=JSON.stringify(shape);
  if (prior?.phase === phase && prior.signature===signature && at-prior.at<300000) return;
  reportedPhases.set(role,{phase,at,signature});
  try { chrome.runtime.sendNativeMessage('it.trsort.push',{mobileCompanion:{role,phase,shape}},()=>{void chrome.runtime.lastError;}); } catch {}
}
function visitKind(value) {
  if (!value) return null; // The extension deliberately has no tabs permission.
  try {
    const u = new URL(value);
    if (u.origin === TR_ORIGIN && /^\/(?:login|auth)(?:\/|$)/.test(u.pathname)) return 'login';
    if (boardURL(value)) return u.searchParams.get('tr-segnali-sync')==='1'?'marked':'board';
  } catch {}
  return 'other';
}
async function identify(tab,documentId) {
  if (!tab || visitKind(tab.url)==='other' || visitKind(tab.pendingUrl)==='other') return null;
  if (tab.pendingUrl || tab.status==='loading' || tab.frozen || tab.discarded) {
    const kind=visitKind(tab.pendingUrl || tab.url);
    return !kind || kind==='login' || kind==='marked'?'pending':null;
  }
  let timer;
  try {
    const timeout=new Promise(resolve=>{timer=setTimeout(()=>resolve(null),500);});
    const options=documentId?{documentId}:{frameId:0};
    const reply=await Promise.race([chrome.tabs.sendMessage(tab.id,{type:'identifyDesktopPortfolio'},options),timeout]);
    const kind=reply?.signInRequired===true && !reply.board && !reply.marked?'login':
      reply?.marked===true?'marked':reply?.board===true?'board':null;
    return !tab.url || visitKind(tab.url)===kind?kind:null;
  } catch {}
  finally { if(timer)clearTimeout(timer); }
  return null;
}
async function isPassive(tab) {
  if (tab.active===false) return true;
  try {
    const win=await chrome.windows.get(tab.windowId);
    return win.focused===false && win.state==='minimized';
  } catch { return false; }
}
async function recoverLogin(tab,sourceTab,url,sourceDocument) {
  if (!(await isPassive(tab))) return;
  const prev=(await chrome.storage.session.get(LAST_RECOVERY))[LAST_RECOVERY];
  if (prev?.id===tab.id && Date.now()-prev.at<300000) return;
  // Recheck both documents immediately before navigating only the owned tab.
  const source=await chrome.tabs.get(sourceTab.id),target=await chrome.tabs.get(tab.id);
  if (!source || !target || source.id===target.id || source.incognito!==target.incognito ||
      (source.url && boardURL(source.url)!==url) || !(await isPassive(target)) ||
      await identify(source,sourceDocument)!=='board' || await identify(target)!=='login') return;
  await chrome.storage.session.set({[LAST_RECOVERY]:{id:target.id,at:Date.now()}});
  await chrome.tabs.update(target.id,{url,active:false});
  recordPhase('worker','login_recovered');
}
function boardURL(value) {
  try {
    const url = new URL(value);
    if (url.origin !== TR_ORIGIN || !/^\/boards\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/?$/i.test(url.pathname)) return null;
    return url.origin + url.pathname + '?tr-segnali-sync=1';
  } catch { return null; }
}
async function desktopPortfolioTab(sourceTab,url,sourceDocument) {
  const saved=(await chrome.storage.session.get(COMPANION_KEY))[COMPANION_KEY];
  const candidates=(await chrome.tabs.query({})).filter(t=>t.id!==sourceTab.id && t.incognito===sourceTab.incognito);
  const owned=candidates.find(t=>t.id===saved);
  const registered=owned && {tab:owned,kind:await identify(owned)};
  if (registered?.kind==='marked') { recordPhase('worker','reused'); return owned.id; }
  const classified=await Promise.all(candidates.map(async tab=>tab===owned?registered:{tab,kind:await identify(tab)}));
  let tab=classified.find(x=>x.kind==='marked')?.tab;
  if (!tab && registered?.kind==='pending') tab=registered.tab;
  if (!tab && registered?.kind==='login') {
    tab=registered.tab;
    const otherVisibleLogin=await Promise.all(classified.filter(x=>x.kind==='login'&&x.tab.id!==saved).map(x=>isPassive(x.tab)));
    if (otherVisibleLogin.every(Boolean)) await recoverLogin(tab,sourceTab,url,sourceDocument);
  }
  if (!tab) {
    for (const item of classified) {
      if ((item.kind==='login' || visitKind(item.tab.pendingUrl || item.tab.url)==='login') && !(await isPassive(item.tab))) {
        recordPhase('worker','waiting_login');
        return null;
      }
    }
    if (await identify(await chrome.tabs.get(sourceTab.id),sourceDocument)!=='board') return null;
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
  const url=boardURL(sender.url),kind=visitKind(sender.url);
  if(sender.id!==chrome.runtime.id || sender.frameId!==0 || !Number.isInteger(sender.tab?.id)) return false;
  if(!url && !(kind==='login' && msg.type==='isDesktopPortfolio')) return false;
  if(msg.type==='desktopPortfolioPhase'){
    const marked=new URL(sender.url).searchParams.get('tr-segnali-sync')==='1';
    if(!marked){reply({ok:false});return false;}
    chrome.storage.session.get(COMPANION_KEY).then(state=>{
      const owner=state[COMPANION_KEY]===sender.tab.id;
      if(owner && ['loaded','waiting_header','opening_investimenti','opening_widget','opening_conto_titoli','portfolio_visible','reconciliation_pending','captured','unmanaged'].includes(msg.phase)){
        recordPhase('companion',msg.phase,msg.shape);
      }
      reply({ok:owner});
    },()=>reply({ok:false}));
    return true;
  }
  if(msg.type==='isDesktopPortfolio'){
    withOwnership(async()=>{
      const saved=(await chrome.storage.session.get(COMPANION_KEY))[COMPANION_KEY];
      if(kind==='login')return {managed:false,owned:saved===sender.tab.id,signInRequired:true};
      if(kind!=='marked')return {managed:false};
      if(saved===sender.tab.id)return {managed:true};
      if(Number.isInteger(saved)){
        let prior;
        try{prior=await chrome.tabs.get(saved);}catch{}
        const registered=await identify(prior);
        if(registered==='marked' || registered==='pending')return {managed:false};
      }
      await chrome.storage.session.set({[COMPANION_KEY]:sender.tab.id});
      return {managed:true};
    }).then(reply,()=>reply({managed:false}));
  }else{
    if(new URL(sender.url).searchParams.has('tr-segnali-sync')){reply({ok:false});return false;}
    recordPhase('board','requested');
    if(!pendingCompanion)pendingCompanion=withOwnership(()=>desktopPortfolioTab(sender.tab,url,sender.documentId)).catch(error=>{recordPhase('worker','create_failed');throw error;}).finally(()=>{pendingCompanion=null;});
    pendingCompanion.then(id=>reply({ok:Number.isInteger(id)}),()=>reply({ok:false}));
  }
  return true;
});
chrome.tabs.onRemoved.addListener(id=>withOwnership(async()=>{
  if((await chrome.storage.session.get(COMPANION_KEY))[COMPANION_KEY]===id)await chrome.storage.session.remove(COMPANION_KEY);
}));
