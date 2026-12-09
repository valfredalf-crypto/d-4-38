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

// Passive capture of the visible portfolio widgets only. No requests, order controls, credentials or automatic navigation.
let lastPortfolio=null,lastCash=null,lastSignature='',lastSentSignature='',lastSentAt=0,retryAt=0,busy=false;
const details=new Map();
const MAX_AGE=15*60000;
const visible=e=>!!e && e.getClientRects().length>0;
function balance(){
 const nodes=[...document.querySelectorAll('section.widgetContainer__content[aria-label="Saldo"] .availableCashWidget')].filter(visible);
 if(nodes.length!==1)return null;
 const cashEUR=parseEUR(nodes[0].textContent);
 return cashEUR!==null && cashEUR>=0?cashEUR:null;
}
function currentSource(now){
 if(!lastPortfolio)return null;
 const positions=lastPortfolio.positions.map(p=>{const d=details.get(p.id),fresh=d && now-d.at<=MAX_AGE;
  return {...p,quantity:fresh?d.quantity:null,avgPurchaseUIEUR:fresh?d.avgPurchaseUIEUR:null,
   averagePriceMeaning:'acquisto_medio_UI_non_fiscale',unitCostBasisEUR:null,costBasisKnown:false,
   quantityObservedAt:fresh?d.at:null};});
 return {kind:'tr-portfolio-dom-v1',source:{kind:'trade-republic-session',collectedAt:lastPortfolio.source.collectedAt,
  scope:'brokerage_visible_panel',portfolioComplete:false,portfolioWidgetComplete:lastPortfolio.portfolioComplete===true,
  quoteTimeKnown:false,method:'passive_visible_dom'},positions,
  cashEUR:lastCash && now-lastCash.at<=MAX_AGE?lastCash.value:null,cashObservedAt:lastCash?.at || null,
  portfolioValueEUR:lastPortfolio.portfolioValueEUR,reconciliation:lastPortfolio.reconciliation,
  captureErrors:lastPortfolio.errors || [],candidates:[],horizonDays:365,capitalEUR:5000};
}
async function capture(){
 if(busy || document.hidden)return;busy=true;
 try{
  const now=Date.now(),views=[...document.querySelectorAll('.brokeragePortfolioView')].filter(visible);
  if(views.length!==1)return;
  if(views.length===1){const next=extractPortfolioDOM(views[0],{collectedAt:now}),signature=JSON.stringify({p:next.positions,total:next.portfolioValueEUR,errors:next.errors});
   if(next.portfolioComplete && signature!==lastSignature){lastPortfolio=next;lastSignature=signature;}}
  const cash=balance();if(cash!==null && (!lastCash || cash!==lastCash.value))lastCash={value:cash,at:now};
  const panels=[...document.querySelectorAll('.portfolioPositionDetailPanel__headerBlock')].filter(visible);
  if(lastPortfolio && panels.length===1){const detail=extractPositionDetailDOM(panels[0],lastPortfolio.positions);if(detail.status==='matched'){
   const old=details.get(detail.id);if(!old || old.quantity!==detail.quantity || old.avgPurchaseUIEUR!==detail.avgPurchaseUIEUR)details.set(detail.id,{...detail,at:now});}}
  const source=currentSource(now);if(!source || now-source.source.collectedAt>MAX_AGE)return;
  const signature=JSON.stringify(source);if((signature===lastSentSignature && !(retryAt>0 && now>=retryAt)) || now-lastSentAt<60000)return;
  lastSentAt=now;lastSentSignature=signature;
  chrome.storage.local.set({'trsort.mobileCapture':source});
  chrome.runtime.sendMessage({mobilePortfolio:source},r=>{void chrome.runtime.lastError;retryAt=Number.isFinite(r?.nextAt)?r.nextAt:r?.stored && ['accepted_by_push_service','unchanged'].includes(r.pushStatus)?0:Date.now()+60000;chrome.storage.local.set({'trsort.mobileStatus':{at:Date.now(),stored:!!r?.stored,pushStatus:r?.pushStatus || r?.err || 'host_unavailable'}});});
 }catch{/* Next observed DOM change may restore a supported shape. Missing data are never synthesized. */}finally{busy=false;}
}
setInterval(capture,2000);document.addEventListener('visibilitychange',capture);capture();

})();
