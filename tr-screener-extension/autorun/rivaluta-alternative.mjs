import {currentPortfolioCash} from './mobile/segnali/portfolio-cash.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {readHeldScenario} from './balanced-holdings.mjs';

const HORIZON=365, CAPITAL=5000, BOOK_AGE=120000;
const finite=Number.isFinite;
const recent=(at,now,age)=>Number.isSafeInteger(at)&&at>0&&at<=now&&now-at<=age;
const round=n=>Math.round(n*100)/100;
const clean=(value,n)=>String(value??'').replace(/[\x00-\x1f\x7f]/g,' ').slice(0,n).trim();
const isinOK=id=>typeof id==='string' && /^[A-Z]{2}[A-Z0-9]{9}\d$/.test(id);
const clock=t=>typeof t==='number'?t:Date.parse(t);
const nameKey=s=>String(s||'').normalize('NFKC').trim().toLocaleLowerCase('it-IT');

function sourceRows(source,asOf) {
  const meta=source?.source;
  if(!['trade-republic-session','trade-republic-export'].includes(meta?.kind) ||
     !recent(meta.collectedAt,asOf,900000) || !Array.isArray(source.positions) || source.positions.length>500 ||
     (meta.portfolioComplete!==true && !(meta.method==='passive_visible_dom' && meta.portfolioWidgetComplete===true)))return [];
  return source.positions.filter(p=>isinOK(p?.id)&&finite(p.marketValueEUR)&&p.marketValueEUR>0);
}
function alertIsins(tag,body,positions) {
  const single=/^tr-portafoglio-calo-([A-Z]{2}[A-Z0-9]{9}\d)$/.exec(tag);
  if(single)return [single[1]];
  const names=String(body).split('\n').map(l=>/^(.+?):\s*[+−-]?[\d.,]+\s*%\s+dal massimo/i.exec(l)?.[1]).filter(Boolean);
  return [...new Set(names.flatMap(name=>{
    const candidates=positions.filter(p=>nameKey(p.name)===nameKey(name)||nameKey(p.name?.slice(0,40))===nameKey(name));
    return candidates.length===1?[candidates[0].id]:[];
  }))];
}
const screens={etf:'ETF SELEZIONE 2',stock:'AZIONI SELEZIONE 2'};
function screenOf(row){
  const screen=String(row.sourceScreen??'').trim().toUpperCase();
  if(row.assetType==='etf' && ['ETF2','ETF SELEZIONE 2'].includes(screen))return screens.etf;
  if(row.assetType==='stock' && ['STOCK2','AZIONI SELEZIONE 2'].includes(screen))return screens.stock;
  return null;
}
function membership(row,counts,now){
  const key=row.assetType==='stock'?'stock2':'etf2';
  return !!screenOf(row) && recent(row.membershipAsOf,now,86400000) && Number.isSafeInteger(counts?.[key]) && counts[key]>0;
}
function provenance(row){
  return {assetType:row.assetType,sourceScreen:screenOf(row),membershipAsOf:row.membershipAsOf,exchange:row.exchange,venueVerified:true};
}
function marketExplanation(reason){
  if(typeof reason==='string' && !/^[a-z0-9_]+$/.test(reason))return clean(reason,160);
  const known={balanced_cache_unavailable:'La cache delle due schede non è disponibile.',stale_or_incomplete_inputs:'Quotazioni, serie storiche o stime non aggiornate.',
    no_eligible_alternative:'Nessun candidato delle schede supera i controlli su netto e rischio.'};
  return known[reason]||'Nessun candidato delle schede con modello e book aggiornati supera i controlli.';
}
function newMoneyRows(market,excluded,now) {
  const normalized=(Array.isArray(market?.rows)?market.rows:[]).map(r=>r&&Object.hasOwn(r,'probabilityPct')?{...r,probability:r.probabilityPct/100}:r).filter(r=>r && isinOK(r.isin) && !excluded.has(r.isin) &&
    membership(r,market.scopeCounts,now) && clean(r.name,75) && r.capitalEUR===CAPITAL && r.exchange==='TIB' && recent(r.quoteAt,now,BOOK_AGE) &&
    finite(r.netEUR)&&r.netEUR>0 && finite(r.p10EUR) && r.p10EUR>=-CAPITAL && r.p10EUR<=r.netEUR &&
    finite(r.probability) && r.probability>.5 && r.probability<=1 &&
    recent(r.fitAt,now,14*86400000) && ['scenario_only','validated'].includes(r.validation));
  const counts=new Map();
  for(const r of normalized)counts.set(r.isin,(counts.get(r.isin)||0)+1);
  return normalized.filter(r=>counts.get(r.isin)===1).sort((a,b)=>b.netEUR-a.netEUR||b.p10EUR-a.p10EUR||a.isin.localeCompare(b.isin));
}
function observedCost(asset,asOf) {
  return asset?.costs?.source==='observed' && recent(clock(asset.costs.asOf),asOf,BOOK_AGE) &&
    asset.forecasts?.some(f=>f.horizonDays===HORIZON && f.validated===true && recent(clock(f.asOf),asOf,14*86400000));
}

async function replacement(source,held,rows,asOf) {
  if(source?.source?.method==='passive_visible_dom')source={...source,...currentPortfolioCash(source,asOf)};
  if(source.source.portfolioComplete!==true || !finite(source.cashEUR) || source.cashEUR<0 || !held?.costBasisKnown ||
     !(finite(held.unitCostBasisEUR)&&held.unitCostBasisEUR>=0&&finite(held.quantity)&&held.quantity>0) ||
     !observedCost(held,asOf) || !Array.isArray(source.candidates))return null;
  const comparable=new Map(rows.filter(r=>r.validation==='validated').map(r=>[r.isin,r]));
  const candidates=source.candidates.filter(c=>comparable.has(c.id) && c.type===comparable.get(c.id).assetType && observedCost(c,asOf));
  if(!candidates.length)return null;
  const {planBalancedReallocation}=await import('./mobile/reallocation.mjs');
  const plan=planBalancedReallocation({positions:source.positions,candidates,cashEUR:source.cashEUR,horizonDays:HORIZON,asOf,
    constraints:source.constraints,cashAnnualRatePct:source.cashAnnualRatePct??0,cashTaxRate:source.cashTaxRate??0});
  const p=plan.proposals?.find(p=>p.fromId===held.id && p.status==='conditional_proposal' && p.costsAlreadyIncluded===true &&
    p.expectedIncrementalNetEUR>0 && p.downsideIncrementalEUR>0 && finite(p.holdNetExpectedEUR)&&finite(p.reallocateNetExpectedEUR));
  if(!p)return null;
  const target=comparable.get(p.toId);
  return {kind:'switch',quality:'validated',...provenance(target),toIsin:target.isin,name:clean(target.name,75),capitalEUR:round(p.amountEUR),
    netEUR:round(p.reallocateNetExpectedEUR),holdNetEUR:round(p.holdNetExpectedEUR),p10EUR:round(p.risk.newLowerNetEUR),
    probability:p.risk.newProbabilityProfit,incrementalEUR:round(p.expectedIncrementalNetEUR),saleTaxEUR:round(p.saleTaxEUR),
    costsEUR:round(p.immediateExecutionCostsEUR),quoteAt:Math.min(target.quoteAt,clock(held.costs.asOf)),fitAt:target.fitAt,
    reason:'Vantaggio rispetto al mantenimento dopo commissioni, spread e imposte. Anche il confronto prudente supera il margine di incertezza.'};
}
async function defaultSource(root) {
  const p=path.join(root,'..','mobile','private','portfolio-source.json');
  try{return JSON.parse(await fs.readFile(p,'utf8'));}catch{return null;}
}
async function defaultMarket(params){
  const {getBalancedCandidates}=await import('./balanced-candidates.mjs');
  return getBalancedCandidates(params);
}

/** Generate the comparison privately on the PC. Never submit an order or send a notification. */
export async function resolveRivaluta({tag,body='',root,now=Date.now,readPortfolio=defaultSource,readMarket=defaultMarket,timeoutMs=6500}={}) {
  const start=now(),source=await readPortfolio(root).catch(()=>null),positions=sourceRows(source,start);
  const ids=alertIsins(tag,body,positions),single=ids.length===1&&!/^tr-portafoglio-calo-g/.test(tag),held=single?positions.find(p=>p.id===ids[0]):null;
  const exclude=new Set([...ids,...positions.map(p=>p.id)]);
  let timer,market;
  try {
    market=await Promise.race([readMarket({root,asOf:start,excludeIsins:[...exclude],capitalEUR:CAPITAL,deadlineMs:timeoutMs}),
      new Promise(resolve=>{timer=setTimeout(()=>resolve({reason:'Il confronto di mercato non è arrivato entro il tempo disponibile.'}),timeoutMs);})]);
  }catch{market={reason:'Fonti di mercato per il confronto momentaneamente indisponibili.'};}
  finally{clearTimeout(timer);}
  const count=key=>Number.isSafeInteger(market?.scopeCounts?.[key])&&market.scopeCounts[key]>=0?market.scopeCounts[key]:null;
  const asOf=now(),rows=newMoneyRows(market,exclude,asOf),meta={schema:1,horizonDays:HORIZON,asOf,sourceIsin:single?ids[0]:null,
    scopeCounts:{etf2:count('etf2'),stock2:count('stock2')},examined:Number.isSafeInteger(market?.examined)&&market.examined>=0?market.examined:0,eligible:rows.length};
  const motive=!single?'L’avviso raggruppa più posizioni.':!held?'Posizione interessata non confermata da una lettura recente.':
    !held.costBasisKnown?'Costo fiscale della posizione sconosciuto.':source?.source?.portfolioComplete!==true?'Copertura del portafoglio incompleta.':
    'Nessun vantaggio robusto rispetto al mantenimento dopo costi e imposte.';
  if(!rows.length){
    const reason=!meta.scopeCounts.etf2&&!meta.scopeCounts.stock2?
      'Appartenenza alle schede ETF Selezione 2 e Azioni Selezione 2 non verificata.':
      marketExplanation(market?.reason);
    return {...meta,kind:'none',reason:clean(reason+' '+motive,180)};
  }
  const proposal=held?await replacement(source,held,rows,asOf).catch(()=>null):null;
  if(proposal)return {...meta,...proposal};
  const r=rows[0];
  const sourceScenario=held&&root?await readHeldScenario(root,held.id,asOf,r.quoteAt):null;
  return {...meta,kind:'new_money',quality:r.validation,...provenance(r),
    ...(sourceScenario?{sourceScenario}:{}),
    ...(Number.isInteger(r.sri)?{sri:r.sri}:{}),...(Number.isFinite(r.recommendedHoldingYears??r.recommendedYears)?{recommendedYears:r.recommendedHoldingYears??r.recommendedYears}:{}),
    ...(['global_multi_asset','global_bond','global_equity'].includes(r.assetClass)?{class:r.assetClass}:{}),toIsin:r.isin,name:clean(r.name,75),capitalEUR:CAPITAL,netEUR:round(r.netEUR),p10EUR:round(r.p10EUR),
    probability:r.probability,quoteAt:r.quoteAt,fitAt:r.fitAt,reason:clean(motive+' Confronto per nuova liquidità, senza vendere la posizione.',180)};
}
