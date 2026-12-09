(()=>{
/** Pure DOM extraction. No network, storage, orders, or embedded account data. */
const ISIN = /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/;
const text = (v) => typeof v === 'string' ? v.replace(/[\u00a0\u202f]/g, ' ').trim() : '';
const nameKey = (v) => text(v).replace(/\s+/g, ' ');
const nonnegative = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;

function parseItalianNumber(value) {
  const s = text(value);
  if (!/^-?(?:\d+|\d{1,3}(?:\.\d{3})+|\d{1,3}(?: \d{3})+)(?:,\d+)?$/.test(s)) return null;
  const n = Number(s.replace(/[. ]/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

/** Only an entire value carrying an explicit EUR marker is accepted. */
function parseEUR(value) {
  const s = text(value), m = /^(?:EUR|€)\s*(.+)$/.exec(s) || /^(.+?)\s*(?:EUR|€)$/.exec(s);
  return m ? parseItalianNumber(m[1]) : null;
}

/** The header accessibility label uses machine decimals, unlike visible Italian values. */
function parseHeaderEUR(value) {
  const m = /^(\d+(?:\.\d+)?)\s+EUR$/.exec(text(value));
  if (!m) return null;
  const n = Number(m[1]);
  return nonnegative(n) ? n : null;
}

function normalizePortfolio({ rows = [], totalLabel = null, collectedAt = Date.now(), rootFound = true } = {}) {
  const errors = [], positions = [], seen = new Set();
  if (!rootFound) errors.push('portfolio_root_missing');
  if (!Array.isArray(rows)) { rows = []; errors.push('invalid_rows'); }
  if (rows.length > 500) errors.push('too_many_rows');
  for (const r of rows.slice(0, 500)) {
    const id = text(r?.isin), parentValue = text(r?.parentValue), name = nameKey(r?.name);
    const marketValueEUR = parseEUR(r?.valueText);
    if (!ISIN.test(id) || !(parentValue === id || parentValue.startsWith(id + '-'))) { errors.push('identity_mismatch'); continue; }
    if (seen.has(id)) { errors.push('duplicate_position'); continue; }
    seen.add(id);
    if (!name || !nonnegative(marketValueEUR)) { errors.push('invalid_position_value_or_name'); continue; }
    positions.push({ id, isin: id, name, type: null, assetType: null, marketValueEUR,
      quantity: null, avgPurchaseUIEUR: null, costBasisKnown: false, unitCostBasisEUR: null });
  }
  const totalEUR = parseHeaderEUR(totalLabel), sumEUR = positions.reduce((s, p) => s + p.marketValueEUR, 0);
  if (totalEUR === null) errors.push('portfolio_total_not_explicit_eur');
  const toleranceEUR = rows.length * .02, differenceEUR = totalEUR === null ? null : sumEUR - totalEUR;
  if (differenceEUR !== null && Math.abs(differenceEUR) > toleranceEUR + 1e-8) errors.push('portfolio_total_mismatch');
  const portfolioComplete = rootFound && errors.length === 0 && positions.length === rows.length;
  return { positions, cashEUR: null, portfolioValueEUR: totalEUR, portfolioComplete,
    source: { kind: 'trade-republic-session', collectedAt, portfolioComplete },
    reconciliation: { rowsSeen: rows.length, rowsAccepted: positions.length, sumEUR, totalEUR, differenceEUR, toleranceEUR },
    errors: [...new Set(errors)] };
}

function extractPortfolioDOM(root, { collectedAt = Date.now() } = {}) {
  const view = root?.matches?.('.brokeragePortfolioView') ? root : root?.querySelector?.('.brokeragePortfolioView');
  if (!view) return normalizePortfolio({ rootFound: false, collectedAt });
  const rows = Array.from(view.querySelectorAll('.portfolioPositionListItem')).map((item) => ({
    isin: item.querySelector('[data-isin]')?.getAttribute('data-isin'),
    parentValue: item.closest('[data-value]')?.getAttribute('data-value'),
    name: item.querySelector('.list-item__title')?.textContent,
    valueText: item.querySelector('.list-item__subtitle')?.textContent,
  }));
  const section = view.querySelector('.portfolioHeader__valueSection');
  const labels = Array.from(section?.querySelectorAll('[aria-label]') || []).map((e) => e.getAttribute('aria-label')).filter((v) => parseHeaderEUR(v) !== null);
  return normalizePortfolio({ rows, totalLabel: labels.length === 1 ? labels[0] : null, collectedAt });
}

function normalizePositionDetail({ name, totalText, quantityText, averageText, ambiguousFields = false } = {}, currentHoldings = []) {
  const errors = [], matches = currentHoldings.filter((p) => nameKey(p.name) === nameKey(name) && nameKey(name));
  if (matches.length !== 1) errors.push('detail_name_not_unique');
  if (ambiguousFields) errors.push('ambiguous_detail_fields');
  const marketValueEUR = parseEUR(totalText), quantity = parseItalianNumber(quantityText), avgPurchaseUIEUR = parseEUR(averageText);
  if (!nonnegative(marketValueEUR) || !nonnegative(quantity) || quantity <= 0 || !nonnegative(avgPurchaseUIEUR)) errors.push('invalid_detail_values');
  if (matches.length === 1 && nonnegative(marketValueEUR) && Math.abs(matches[0].marketValueEUR - marketValueEUR) > .02 + 1e-8) errors.push('detail_total_mismatch');
  return { status: errors.length ? 'unavailable' : 'matched', id: matches.length === 1 ? matches[0].id : null,
    name: nameKey(name), marketValueEUR, quantity, avgPurchaseUIEUR,
    costBasisKnown: false, unitCostBasisEUR: null, errors };
}

function extractPositionDetailDOM(root, currentHoldings = []) {
  const names = Array.from(root?.querySelectorAll?.('.portfolioPositionDetailPanel__subtitle') || []);
  const fields = new Map();
  for (const title of root?.querySelectorAll?.('.list-row__title') || []) {
    const key = nameKey(title.textContent);
    if (!['Totale', 'Azioni', 'Acquisto medio'].includes(key)) continue;
    const values = fields.get(key) || [];
    values.push(title.closest('.list-row')?.querySelector('.list-row__trailing')?.textContent);
    fields.set(key, values);
  }
  return normalizePositionDetail({ name: names.length === 1 ? names[0].textContent : '',
    totalText: fields.get('Totale')?.[0], quantityText: fields.get('Azioni')?.[0], averageText: fields.get('Acquisto medio')?.[0],
    ambiguousFields: names.length !== 1 || ['Totale', 'Azioni', 'Acquisto medio'].some((k) => fields.get(k)?.length !== 1) }, currentHoldings);
}

function enrichPositionFromDetail(holdings, detail) {
  return holdings.map((p) => detail?.status === 'matched' && p.id === detail.id ? { ...p,
    quantity: detail.quantity, avgPurchaseUIEUR: detail.avgPurchaseUIEUR, costBasisKnown: false, unitCostBasisEUR: null } : { ...p });
}

// Passive capture and dedicated background view of the same Trade Republic session.
const syncMarker = typeof location !== 'undefined' && new URL(location.href).searchParams.get('tr-segnali-sync') === '1';
if(typeof chrome.runtime.onMessage?.addListener==='function'){
 chrome.runtime.onMessage.addListener((msg,sender,reply)=>{
  if(msg?.type!=='identifyDesktopPortfolio' || sender.id!==chrome.runtime.id)return false;
  const board=/^\/boards\//.test(location.pathname);
  reply({marked:syncMarker && board,board,signInRequired:/^\/(?:login|auth)(?:\/|$)/.test(location.pathname)});return false;
 });
}
const activeElement = e=>!!e && e.getClientRects().length>0;
const simplify = value=>String(value || '').replace(/[\u00a0\u202f]/g,' ').replace(/\s+/g,' ').trim();
function labelOf(e){
 const names=[e.getAttribute('aria-label'),e.getAttribute('title'),e.getAttribute('aria-labelledby')?.split(/\s+/).map(id=>document.getElementById(id)?.textContent).join(' ')];
 return names.map(simplify).filter(Boolean);
}
function headerControl(label){
 const candidates=[...document.querySelectorAll('.pageHeader__menu button.rounded-button,.pageHeader__menuItem button.rounded-button')].filter(activeElement);
 const found=candidates.filter(b=>labelOf(b).includes(label) || new RegExp('^'+label+'(?:\\s|[+−–€0-9-]|$)','u').test(simplify(b.innerText)) || [...b.querySelectorAll('[aria-label],[title]')].some(c=>labelOf(c).includes(label)));
 return found.length===1 ? found[0] : null;
}
function signedCashEUR(value){
 const normalized=simplify(String(value || '').replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g,'')).replace(/[\u2212\u2013]/g,'-').replace(/-\s+(?=\d)/g,'-');
 const displayed=parseEUR(normalized);
 if(displayed!==null)return displayed;
 const machine=/^(-?\d+(?:\.\d+)?) EUR$/.exec(normalized);
 return machine && Number.isFinite(Number(machine[1])) ? Number(machine[1]) : null;
}
function scopedCash(node,label){
 if(!node)return null;
 const values=new Set();
 // Amounts may be rendered visually inside aria-hidden children. Only inspect
 // this single read-only, currency-labelled control, never the surrounding menu.
 for(const child of [node,...node.querySelectorAll('*')]){
  for(const raw of [child.getAttribute('aria-label'),child.textContent,child===node?child.innerText:null]){
   if(!raw)continue;
   const field=simplify(raw).replace(new RegExp('^'+label+'\\s*','iu'),'');
   const value=signedCashEUR(field);
   if(value!==null)values.add(value);
  }
 }
 return values.size===1?[...values][0]:null;
}
function headerCash(){return scopedCash(headerControl('Liquidità'),'Liquidità');}
let managed=false,lastEnsure=0,managedStartedAt=Date.now(),lastOpenedAt=0,lastAction='';
function brokerageMenuItem(){
 const scopes=[...document.querySelectorAll('[role="menu"],[role="dialog"],[data-part="positioner"],[data-side][data-state="open"],[class*="opover"][class*="ontent"],[class*="ropdown"][class*="ontent"]')].filter(activeElement);
 const candidates=new Set();
 for(const scope of scopes){
  for(const node of scope.querySelectorAll('button,[role="button"],[role="menuitem"],[role="option"],[data-testid="list-item"]')){
   const label=labelOf(node).some(n=>n==='Conto titoli') || [...node.querySelectorAll('span,p,strong')].some(n=>simplify(n.textContent)==='Conto titoli') || simplify(node.textContent)==='Conto titoli';
   if(label && activeElement(node))candidates.add(node);
  }
 }
 const inner=[...candidates].filter(n=>![...candidates].some(other=>other!==n && n.contains(other)));
 return inner.length===1 ? inner[0] : null;
}
let lastCompanionPhase='',lastShape='';
function portfolioShape(){
 const count=selector=>Math.min(20,[...document.querySelectorAll(selector)].filter(activeElement).length);
 return {drawers:count('.profileWidgetsDrawer,.wealthWidgetsFeature,[role="dialog"]'),
  labelled:count('.widgetContainer__content[aria-label="Conto titoli"]'),widgets:count('.widgetContainer__content'),
  cashCards:count('.widgetContainer__content[aria-label="Saldo"]'),views:count('.brokeragePortfolioView'),
  rows:count('.portfolioPositionListItem'),invest:headerControl('Investimenti')?1:0,cashHead:headerCash()===null?0:1,
  pending:pendingDetail?1:0,details:Math.min(20,details.size),stages:count('.profileWidgetsDrawer__primaryZone .widgetStage'),
  overlays:count('.profileWidgetsDrawer__overlay'),detailsShown:count('.portfolioPositionDetailPanel__headerBlock'),
  hidden:document.hidden?1:0,attempted:Math.min(20,attemptedDetails.size)};
}
function companionPhase(phase){
 if(!syncMarker)return;
 const shape=managed?portfolioShape():undefined,key=JSON.stringify(shape);
 if(lastCompanionPhase===phase && lastShape===key)return;
 lastCompanionPhase=phase;lastShape=key;
 try{chrome.runtime.sendMessage({type:'desktopPortfolioPhase',phase,shape}).catch(()=>{});}catch{}
}
function companionAction(){
 if(!managed || pendingDetail)return;
 if([...document.querySelectorAll('.brokeragePortfolioView')].some(visible)){companionPhase('portfolio_visible');return;}
 // The official widget may appear under the account drawer or in a portal.
 // Both variants carry the same exclusive brokerage account label.
 const labelled=[...document.querySelectorAll('.widgetContainer__content')].filter(e=>
  activeElement(e) && (labelOf(e).includes('Conto titoli') ||
   !!e.closest('.profileWidgetsDrawer,.wealthWidgetsFeature,.widgetStage,[role="dialog"]') &&
    [...e.querySelectorAll('span,p,strong,header')].some(c=>simplify(c.textContent)==='Conto titoli')));
 const widgets=labelled.filter(e=>!labelled.some(other=>other!==e && e.contains(other)));
 const drawer=[...document.querySelectorAll('.profileWidgetsDrawer')].find(visible);
 const cashCard=drawer?.querySelector('.widgetContainer__content[aria-label="Saldo"]');
 const haveCash=lastCash && lastCash.context===contextId && Date.now()-lastCash.at<=MAX_AGE;
 if(!haveCash && headerCash()===null && !widgets.length){
  if(cashCard && visible(cashCard))return;
  const control=headerControl('Liquidità');
  if(control && (lastAction!=='liquidita' || Date.now()-lastOpenedAt>=15000) && Date.now()-lastOpenedAt>=1000){
   lastAction='liquidita';lastOpenedAt=Date.now();control.click();return;
  }
 }
 if(haveCash && cashCard && visible(cashCard)){
  const overlay=drawer?.querySelector('.profileWidgetsDrawer__overlay');
  if(overlay && lastAction!=='close_cash' && Date.now()-lastOpenedAt>=1000){
   lastAction='close_cash';lastOpenedAt=Date.now();overlay.click();return;
  }
 }
 let target=widgets.length===1 ? widgets[0] : brokerageMenuItem();
 if(!target && widgets.length===0)target=headerControl('Investimenti');
 if(!target){companionPhase('waiting_header');return;}
 const name=target===headerControl('Investimenti')?'investimenti':widgets.includes(target)?'widget':'conto-titoli';
 const phase='opening_'+name.replace('-','_');companionPhase(phase);
 if(Date.now()-lastOpenedAt<(lastAction===name?15000:1000))return;
 // A render can display its header before account hydration attaches handlers.
 // Never toggle Investimenti closed while an official drawer is already open.
 if(name==='investimenti' && drawer)return;
 lastAction=name;lastOpenedAt=Date.now();target.click();
}
async function companionTick(){
 if(!syncMarker){
  if(typeof location!=='undefined' && !document.hidden && Date.now()-lastEnsure>=60000 && /^\/boards\//.test(location.pathname) && headerControl('Investimenti')){
   lastEnsure=Date.now();
   try{await chrome.runtime.sendMessage({type:'ensureDesktopPortfolio'});}catch{}
  }
  return;
 }
 if(!/^\/boards\//.test(location.pathname)){
  if(managed){endPublishedScope();managed=false;resetContext();}
  return;
 }
 if(!managed){
  companionPhase('loaded');
  try{managed=(await chrome.runtime.sendMessage({type:'isDesktopPortfolio'}))?.managed===true;}catch{}
 }
 if(!managed){companionPhase('unmanaged');return;}
 releaseMissingDetail(Date.now());
 const age=Date.now()-managedStartedAt;
 const withinPass=lastPortfolio?.positions.some(p=>!details.has(p.id)) && age<7*60000;
 if(age>=5*60000 && !pendingDetail && !withinPass && navigator.onLine){
  // Fetch a new authenticated view even when prices do not move. Only its
  // reconciled response can create a new acquisition time.
  location.reload();return;
 }
 companionAction();
}
let lastPortfolio=null,lastCash=null,lastSignature='',lastSentSignature='',lastSentAt=0,retryAt=0,busy=false,lastSentDetailCount=0;
let pendingDetail=null;const attemptedDetails=new Map();
const details=new Map();
const MAX_AGE=15*60000;
const visible=e=>!!e && e.getClientRects().length>0;
function balance(){
 const cards=[...document.querySelectorAll('.widgetContainer__content[aria-label="Saldo"]')].filter(visible);
 return cards.length===1?scopedCash(cards[0],'Saldo'):null;
}
// This context is generated locally. Never copy the broker's identifiers or
// credentials to the native host. The two views must share one browser document.
let contextId='',contextPath='',contextMarker=null;
function resetContext(){
 contextId=typeof crypto.randomUUID==='function'?crypto.randomUUID():Array.from(crypto.getRandomValues(new Uint8Array(16)),v=>v.toString(16).padStart(2,'0')).join('');
 lastCash=null;lastPortfolio=null;lastSignature='';lastSentSignature='';lastSentAt=0;lastSentDetailCount=0;pendingDetail=null;attemptedDetails.clear();details.clear();
}
function endPublishedScope(){
 try{chrome.runtime.sendMessage({type:'desktopPortfolioScopeEnded'}).catch(()=>{});}catch{}
}
function accountContext(){
 const path=location.origin+location.pathname;
 // If the app exposes an account marker, any transition, including its
 // removal, invalidates earlier observations from this document.
 const markers=new Set([...document.querySelectorAll('[data-account-id]')].map(e=>e.getAttribute('data-account-id')).filter(Boolean));
 const marker=markers.size===1?[...markers][0]:null;
 if(contextId && (marker!==contextMarker || markers.size>1))endPublishedScope();
 if(!contextId || path!==contextPath || marker!==contextMarker)resetContext();
 contextPath=path;contextMarker=marker;
 if(!/^\/boards\//.test(location.pathname) || markers.size>1){resetContext();return null;}
 return contextId;
}
document.addEventListener('click',event=>{
 const target=event.target?.closest?.('button,[role="button"],[role="menuitem"],a');
 if(!target)return;
 const labels=[...labelOf(target),simplify(target.innerText)];
 if(labels.some(s=>/^(?:cambia (?:conto|account)|esci|logout|sign out|switch account)$/i.test(s))){endPublishedScope();resetContext();}
 else if(labels.some(s=>/^(?:profilo|account)$/i.test(s)))resetContext();
},true);
if(typeof window!=='undefined'){
 window.addEventListener('pagehide',resetContext);
 window.addEventListener('popstate',accountContext);
}
// Capture the identity at the actual Trade Republic position row, before the
// application switches to its separate read-only detail drawer.
let selectedPosition=null;
document.addEventListener('click',event=>{
 const row=event.target?.closest?.('.portfolioPositionListItem');
 if(!row || !row.closest('.brokeragePortfolioView'))return;
 const id=row.querySelector('[data-isin]')?.getAttribute('data-isin');
 const key=row.closest('[data-value]')?.getAttribute('data-value') || '';
 if(!ISIN.test(id) || !(key===id || key.startsWith(id+'-')))return;
 selectedPosition={id,context:contextId,at:Date.now()};
},true);
function displayedDetail(root,holdings,selected,now){
 const nodes=[...root.querySelectorAll('span,p,div,strong,h1,h2,h3,dt,dd')];
 const labelNodes=(label)=>nodes.filter(e=>simplify(e.textContent)===label && ![...e.children].some(c=>simplify(c.textContent)===label));
 if(!labelNodes('Posizione').length || !labelNodes('Panoramica').length)return null;
 const matches=holdings.filter(p=>labelNodes(p.name).length===1);
 if(matches.length!==1)return null;
 const holding=matches[0];
 function value(label,parse){
  const labels=labelNodes(label);
  if(labels.length!==1)return null;
  for(let node=labels[0].parentElement;node && node!==root;node=node.parentElement){
   const s=simplify(node.textContent);
   if(!s.startsWith(label))continue;
   const parsed=parse(s.slice(label.length).trim());if(parsed!==null)return parsed;
  }
  return null;
 }
 const marketValueEUR=value('Totale',parseEUR),quantity=value('Azioni',parseItalianNumber),avgPurchaseUIEUR=value('Acquisto medio',parseEUR);
 if(!nonnegative(marketValueEUR) || !nonnegative(quantity) || quantity<=0 || !nonnegative(avgPurchaseUIEUR))return null;
 const anchored=selected?.id===holding.id && selected.context===contextId && now-selected.at>=0 && now-selected.at<=90000;
 if(!anchored && Math.abs(holding.marketValueEUR-marketValueEUR)>.02000001)return null;
 return {id:holding.id,quantity,avgPurchaseUIEUR,status:'matched'};
}
function observePositionDetail(now){
 if(!lastPortfolio || now-lastPortfolio.source.collectedAt>MAX_AGE)return;
 const scopes=[...document.querySelectorAll('.profileWidgetsDrawer__primaryZone .widgetStage')].filter(visible);
 const blocks=[...document.querySelectorAll('.portfolioPositionDetailPanel__headerBlock')].filter(visible);
 const typed=blocks.length===1?extractPositionDetailDOM(blocks[0].closest('.portfolioPositionDetailPanel') || blocks[0],lastPortfolio.positions):null;
 const detail=typed?.status==='matched'?typed:scopes.length===1?displayedDetail(scopes[0],lastPortfolio.positions,selectedPosition,now):null;
 if(!detail)return;
 const prior=details.get(detail.id);
 if(!prior || prior.quantity!==detail.quantity || prior.avgPurchaseUIEUR!==detail.avgPurchaseUIEUR || now-prior.at>60000)details.set(detail.id,{...detail,at:now});
}
function releaseMissingDetail(now){
 if(!pendingDetail || now-pendingDetail.openedAt<12000)return;
 const stillOpen=[...document.querySelectorAll('.profileWidgetsDrawer__overlay,.portfolioPositionDetailPanel__headerBlock')].some(visible);
 if(stillOpen)return;
 // A vanished drawer (including session expiry) cannot supply a quantity.
 // Release its pending row so the next authenticated pass can start afresh.
 attemptedDetails.set(pendingDetail.id,now);pendingDetail=null;selectedPosition=null;lastAction='';lastOpenedAt=0;
}
function managedDetailStep(now,view){
 if(!managed || !lastPortfolio?.portfolioComplete || now-lastPortfolio.source.collectedAt>MAX_AGE)return;
 if(pendingDetail){
  const overlays=[...document.querySelectorAll('.profileWidgetsDrawer__overlay')].filter(visible);
  const complete=details.has(pendingDetail.id);
  if(!complete && now-pendingDetail.openedAt<10000)return;
  const overlay=overlays.length===1?overlays[0]:null;
  // This closes only the owned passive tab's official read-only drawer.
  // The usual Investimenti > Conto titoli path then loads the next position.
  if(!overlay || !visible(overlay))return;
  attemptedDetails.set(pendingDetail.id,now);pendingDetail=null;lastAction='';lastOpenedAt=now;
  overlay.click();return;
 }
 if(!view || !visible(view) || now-lastOpenedAt<1500 || !lastCash || lastCash.context!==contextId)return;
 // The broker can teleport this reconciled portfolio panel outside its drawer.
 // Each permitted row is verified below against the panel's current holding.
 for(const holding of lastPortfolio.positions){
  const recent=details.get(holding.id);
  if(recent && now-recent.at<MAX_AGE-60000 || now-(attemptedDetails.get(holding.id) || 0)<60000)continue;
  const rows=[...view.querySelectorAll('.portfolioPositionListItem')].filter(row=>{
   const isin=row.querySelector('[data-isin]')?.getAttribute('data-isin');
   const parent=row.closest('[data-value]')?.getAttribute('data-value') || '';
   const title=nameKey(row.querySelector('.list-item__title')?.textContent);
   return visible(row) && isin===holding.id && title===holding.name && (parent===isin || parent.startsWith(isin+'-'));
  });
  if(rows.length!==1)continue;
  pendingDetail={id:holding.id,openedAt:now};selectedPosition={id:holding.id,context:contextId,at:now};
  lastOpenedAt=now;rows[0].click();return;
 }
}
function currentSource(now){
 if(!lastPortfolio || lastPortfolio.accountContext!==contextId)return null;
 const cash=lastCash && lastCash.context===contextId && now>=lastCash.at && now-lastCash.at<=MAX_AGE?lastCash:null;
 const positions=lastPortfolio.positions.map(p=>{const d=details.get(p.id),fresh=d && now-d.at<=MAX_AGE;
  return {...p,quantity:fresh?d.quantity:null,avgPurchaseUIEUR:fresh?d.avgPurchaseUIEUR:null,
   averagePriceMeaning:'acquisto_medio_UI_non_fiscale',unitCostBasisEUR:null,costBasisKnown:false,
   quantityObservedAt:fresh?d.at:null};});
 return {kind:'tr-portfolio-dom-v1',source:{kind:'trade-republic-session',collectedAt:lastPortfolio.source.collectedAt,
  scope:'brokerage_visible_panel',accountContext:contextId,portfolioComplete:false,portfolioWidgetComplete:lastPortfolio.portfolioComplete===true,
  quoteTimeKnown:false,method:'passive_visible_dom'},positions,
  cashEUR:cash?.value ?? null,cashObservedAt:cash?.at ?? null,cashAccountContext:cash?.context ?? null,
  portfolioValueEUR:lastPortfolio.portfolioValueEUR,reconciliation:lastPortfolio.reconciliation,
  captureErrors:lastPortfolio.errors || [],candidates:[],horizonDays:365,capitalEUR:5000};
}
async function capture(){
 if(busy)return;busy=true;
 try{
  if(typeof location!=='undefined')await companionTick();
  if ((syncMarker && !managed) || (document.hidden && !managed)) return;
  const now=Date.now(),context=accountContext();if(!context)return;
  // Saldo and Conto titoli occupy different views of the same drawer. Observe
  // cash when it is rendered, then attach it only to a fresh reconciled account.
  const cash=balance() ?? headerCash();if(cash!==null && (!lastCash || cash!==lastCash.value || now-lastCash.at>=60000))lastCash={value:cash,at:now,context};
  const views=[...document.querySelectorAll('.brokeragePortfolioView')].filter(visible);
  if(views.length>1)return;
  if(views.length===1){const next=extractPortfolioDOM(views[0],{collectedAt:now}),signature=JSON.stringify({p:next.positions,total:next.portfolioValueEUR,errors:next.errors});
   if(!next.portfolioComplete){companionPhase('reconciliation_pending');return;}
   if(signature!==lastSignature){companionPhase('captured');next.accountContext=context;lastPortfolio=next;lastSignature=signature;}}
  observePositionDetail(now);
  managedDetailStep(now,views[0]);
  if(managed)companionPhase(lastCompanionPhase || 'loaded');
  if(!views.length && !document.querySelector('.profileWidgetsDrawer__primaryZone .widgetStage,.portfolioPositionDetailPanel__headerBlock'))return;
  const source=currentSource(now);if(!source || now-source.source.collectedAt>MAX_AGE)return;
  const signature=JSON.stringify(source),quantityCount=source.positions.filter(p=>p.quantity!==null).length;
  const enriched=quantityCount>lastSentDetailCount;
  if((signature===lastSentSignature && !(retryAt>0 && now>=retryAt)) || (!enriched && now-lastSentAt<60000) || (retryAt>now && !enriched))return;
  const cashVerified=source.cashEUR!==null && source.cashAccountContext===contextId;
  const gate=await chrome.runtime.sendMessage({type:'desktopPortfolioPublication',
   complete:cashVerified && quantityCount===source.positions.length,positions:source.positions.length,
   quantityCount,cashVerified,context:contextId,observedAt:source.source.collectedAt});
  if(gate?.allow!==true){retryAt=Number.isFinite(gate?.nextAt)?gate.nextAt:now+10000;return;}
  lastSentAt=now;lastSentSignature=signature;lastSentDetailCount=quantityCount;retryAt=0;
  chrome.runtime.sendMessage({mobilePortfolio:source},r=>{
   void chrome.runtime.lastError;
   retryAt=Number.isFinite(r?.nextAt)?r.nextAt:r?.stored && ['accepted_by_push_service','unchanged'].includes(r.pushStatus)?0:Date.now()+60000;
   if(r?.stored)chrome.storage.local.set({'trsort.mobileCapture':source});
   chrome.storage.local.set({'trsort.mobileStatus':{at:Date.now(),stored:!!r?.stored,pushStatus:r?.pushStatus || r?.err || 'host_unavailable'}});
  });
 }catch{/* Next observed DOM change may restore a supported shape. Missing data are never synthesized. */}finally{busy=false;}
}
if(typeof location!=='undefined' && /^\/(?:login|auth)(?:\/|$)/.test(location.pathname))endPublishedScope();
setInterval(capture,2000);document.addEventListener('visibilitychange',capture);capture();

})();
