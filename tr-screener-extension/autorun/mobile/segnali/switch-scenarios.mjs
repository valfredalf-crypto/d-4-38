import {readMarketGeneration} from './market-generation.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {BALANCED_DEFAULTS} from '../reallocation.mjs';

const DAYS=[7,91,365],tax=.26,fee=1,annualStamp=.002;
const isId=v=>typeof v==='string'&&/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(v);
const finite=Number.isFinite;
const round=n=>Math.round(n*100)/100;
const age=(v,n,max)=>Number.isSafeInteger(v)&&v>0&&v<=n&&n-v<=max;
const labels={stock:'Azioni selezione 2',etf:'ETF selezione 2'};
const sameName=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.trim().toLowerCase()===b.toLowerCase();
const terminalTax=(gross,base,type,exitFee=fee)=>tax*Math.max(0,gross-(type==='stock'?exitFee:0)-base);
function checkLeg(v,now,requireRoute=true,maxStampYears=1.01){
 const b=v?.book,g=v?.gross;
 return typeof v?.venueVerified==='boolean'&&(!requireRoute||v.venueVerified)&&age(v.quoteAt,now,120000)&&age(v.fitAt,now,14*86400000)&&b?.exchange==='TIB'&&b.currency==='EUR'&&
  [b.bid,b.ask,b.bidSize,b.askSize].every(x=>finite(x)&&x>0)&&b.ask>=b.bid&&age(b.bidAt,now,120000)&&age(b.askAt,now,120000)&&
  Math.abs(b.bidAt-b.askAt)<=60000&&g?.kind==='terminal_mid_ratio'&&g.factors?.length===48&&g.factors.every(x=>finite(x)&&x>0)&&
  finite(g.stampYears)&&g.stampYears>0&&g.stampYears<=maxStampYears;
}
function terminal(leg,units,base,type,cache,exitFee=fee,entireQty=null,existing=null){
 let curves=cache.get(leg);if(!curves){curves=new Map();cache.set(leg,curves);}
 const key=[units,base,type,exitFee,entireQty,existing?.quantity,existing?.unitCostBasisEUR].join('|');if(curves.has(key))return curves.get(key);
 const {bid,ask}=leg.book,mid=(bid+ask)/2;
 const values=leg.gross.factors.map(f=>{const gross=units*bid*f;
   let gainTax=terminalTax(gross,base,type,exitFee);
   if(existing){
    const priorGross=existing.quantity*bid*f,priorBasis=existing.quantity*existing.unitCostBasisEUR;
    gainTax=terminalTax(priorGross+gross,priorBasis+base,type)-terminalTax(priorGross,priorBasis,type);
   }else if(type==='stock'&&finite(entireQty)&&entireQty>units){
    const residual=entireQty-units,unitBasis=base/units;
    gainTax=terminalTax(entireQty*bid*f,entireQty*unitBasis,type)-terminalTax(residual*bid*f,residual*unitBasis,type);
   }
   return gross-exitFee-gainTax-units*mid*f*annualStamp*leg.gross.stampYears;
 }).sort((a,b)=>a-b);
 const result={mean:values.reduce((a,b)=>a+b,0)/values.length,p10:values[Math.ceil(values.length*.1)-1],p90:values[Math.ceil(values.length*.9)-1]};
 curves.set(key,result);return result;
}
const performanceHorizons=[['1m',30,1/12],['3m',91,.25],['6m',183,.5],['1y',365,1],['3y',1095,3]];
function missingPerformance(horizon,horizonDays,capitalEUR,reason){
 return {horizon,horizonDays,status:'unavailable',capitalEUR,netEUR:null,netPct:null,p10EUR:null,p10Pct:null,quoteAt:null,fitAt:null,reason,comparison:{status:'unavailable',reason}};
}
function missingPerformanceTable(row,reason){
 const cost=Number.isSafeInteger(row.buyQty)&&row.buyQty>0&&finite(row.buyAskEUR)&&row.buyAskEUR>0?round(row.buyQty*row.buyAskEUR+fee):null;
 return performanceHorizons.map(([key,days])=>missingPerformance(key,days,cost,reason));
}
function sameBook(leg,anchor){
 if(leg?.isin!==anchor?.isin||leg?.assetType!==anchor?.assetType||leg?.quoteAt!==anchor?.quoteAt)return false;
 return ['bid','ask','bidAt','askAt','currency','exchange'].every(k=>leg.book?.[k]===anchor.book?.[k]);
}
function performanceLeg(index,legacy,anchor,horizonDays,years,now,requireRoute){
 const detailed=index?.[horizonDays],original=([91,365].includes(horizonDays)?legacy?.[horizonDays]:null);
 const leg=original??detailed;
 if(!leg || leg.status==='unavailable')return {reason:detailed?.reason?.slice(0,200) || 'Distribuzione storica specifica per questa durata assente nel ciclo.'};
 if((!original&&leg.curveVersion!=='native-target-terms-v1')||leg.horizonDays!==horizonDays||anchor?.modelId!=='algsto-whs-eur-1.0.0'||leg.modelId!==anchor.modelId||
    !sameBook(leg,anchor)||leg.venueVerified!==anchor.venueVerified||!checkLeg(leg,now,requireRoute,3.01)||Math.abs(leg.gross.stampYears-years)>1e-7)
  return {reason:'Il modello o il book di questa durata non corrisponde a quello della proposta.'};
 const metadata=detailed?.curveVersion==='native-target-terms-v1'&&detailed.fitAt===leg.fitAt&&detailed.modelId===leg.modelId&&sameBook(detailed,leg)?detailed:leg;
 return {leg,metadata};
}
function fundSwitch(from,held,sellQty,buyQty,ask,wealth,cache){
 const sale=sellQty*held.book.bid,buy=buyQty*ask,fromType=held.assetType;
 const zeroGainBase=Math.max(0,sale-(fromType==='stock'?fee:0));
 const known=from.costBasisKnown===true&&finite(from.unitCostBasisEUR)&&from.unitCostBasisEUR>=0;
 const basis=known?sellQty*from.unitCostBasisEUR:zeroGainBase;
 const maxBasis=Math.max(zeroGainBase,sale*Math.max(...held.gross.factors));
 // Both branches retain the unsold shares, so their closing fee is common. Only a new holding adds a closing fee.
 function atBasis(base,fullQuantity=from.quantity){
  const soldTax=terminalTax(sale,base,fromType),cash=sale-fee-soldTax-buy-fee;
  const heldTerminal=terminal(held,sellQty,base,fromType,cache,0,fullQuantity);
  const hold={mean:heldTerminal.mean-sale,p10:heldTerminal.p10-sale,p90:heldTerminal.p90-sale};
  return {hold,cash,soldTax,net:wealth.mean+cash-sale,low:wealth.p10+cash-sale,delta:wealth.mean+cash-heldTerminal.mean,prudent:wealth.p10+cash-sale-hold.p90};
 }
 const central=atBasis(basis);
 // The unknown basis reaches the extreme deltas at zero, today's tax threshold, or a basis above all terminal outcomes.
 const cases=known?[central]:[central,atBasis(0),atBasis(maxBasis)];
 let bounds=cases;
 let uncertainty=0;
 if(fromType==='stock'&&(!known||!finite(from.quantity))){
  // Marginal tax when closing the old position can differ from tax without the common fee
  // by at most the deduction on one fixed closing commission, even at a tax breakpoint.
  bounds=(known?[basis]:[basis,0,maxBasis]).map(base=>atBasis(base,null));
  uncertainty=fee*tax;
 }
 return {sale,buy,known,fromType,central,cases,worst:Math.min(...bounds.map(x=>x.delta))-uncertainty,best:Math.max(...bounds.map(x=>x.delta)),prudent:Math.min(...bounds.map(x=>x.prudent))-uncertainty};
}
function releasedCapital(sale,buy,central,cases){
 const amounts=cases.map(x=>sale-fee-x.soldTax);
 return {saleFeeEUR:fee,saleTaxEUR:round(central.soldTax),saleProceedsEUR:round(sale-fee-central.soldTax),saleProceedsMinEUR:round(Math.min(...amounts)),
  saleProceedsMaxEUR:round(Math.max(...amounts)),buyCapitalEUR:round(buy+fee),residualCashEUR:round(central.cash)};
}
function comparisonForTerm(row,position,held,to,bought,cache,report){
 const f=fundSwitch(position,held,row.sellQty,row.buyQty,to.book.ask,bought,cache);
 const c=f.central,pct=n=>round(100*n/f.sale);
 const oldest=Math.min(held.quoteAt,to.quoteAt,held.book.bidAt,held.book.askAt,to.book.bidAt,to.book.askAt,report.asOf,report.held.asOf);
 return {status:'available',baseEUR:round(f.sale),holdNetEUR:round(c.hold.mean),holdNetPct:pct(c.hold.mean),switchNetEUR:round(c.net),switchNetPct:pct(c.net),
  deltaEUR:round(c.delta),deltaPct:pct(c.delta),deltaMinEUR:round(f.worst),deltaMaxEUR:round(f.best),holdP10EUR:round(c.hold.p10),switchP10EUR:round(c.low),
  exitFeeBasis:'partial_sale_common_source_exit',targetExitFeeBasis:row.targetAlreadyHeld?'shared_existing_holding':'new_order',taxBasisKnown:f.known,...releasedCapital(f.sale,f.buy,c,f.cases),fromQuoteAt:held.quoteAt,toQuoteAt:to.quoteAt,
  fromFitAt:held.fitAt,toFitAt:to.fitAt,validUntil:oldest+120000};
}
export function switchTargetPerformance(row,{source,heldData,heldTargetData,candidateData,targetData,report,now,cache=new WeakMap()}){
 const anchor=candidateData?.rows?.[row.toId]?.[row.horizonDays];
 if(!anchor||candidateData.asOf!==report?.asOf||!age(report?.asOf,now,120000)||!checkLeg(anchor,now)||anchor.isin!==row.toId||anchor.book.ask!==row.buyAskEUR||!Number.isSafeInteger(row.buyQty)||row.buyQty<=0||row.buyQty>anchor.book.askSize){
  return missingPerformanceTable(row,'Quantità o book originario di acquisto non verificati.');
 }
 const buy=row.buyQty*row.buyAskEUR,capital=buy+fee,basis=buy+(anchor.assetType==='stock'?fee:0);
 const perTerm=targetData?.asOf===report.asOf?targetData.rows?.[row.toId]:null;
 const position=source?.positions?.find(p=>p.id===row.fromId);
 const heldLegs=heldData?.rows?.[row.fromId]?.scenarios,heldAnchor=heldLegs?.[row.horizonDays];
 const sameRun=age(report.held?.asOf,now,120000)&&report.held.asOf<=report.asOf&&heldData?.asOf===report.held.asOf;
 const heldTerms=sameRun&&heldTargetData?.asOf===heldData.asOf?heldTargetData.rows?.[row.fromId]:null;
 const hasSource=sameRun&&position&&source.source?.collectedAt===row.portfolioAt&&age(row.portfolioAt,now,900000)&&
  checkLeg(heldAnchor,now,false)&&heldAnchor.isin===row.fromId&&heldAnchor.modelId===anchor.modelId&&
  heldAnchor.book.bid===row.sellBidEUR&&Math.abs(heldAnchor.quoteAt-anchor.quoteAt)<=60000&&Number.isSafeInteger(row.sellQty)&&row.sellQty>0&&row.sellQty<=heldAnchor.book.bidSize;
 return performanceHorizons.map(([horizon,horizonDays,years])=>{
  const target=performanceLeg(perTerm,candidateData.rows[row.toId],anchor,horizonDays,years,report.asOf,true);
  const held=hasSource?performanceLeg(heldTerms,heldLegs,heldAnchor,horizonDays,years,report.held.asOf,false):{reason:'Book o posizione di origine non verificati nella stessa revisione.'};
  if(!target.leg){
   const missing=missingPerformance(horizon,horizonDays,round(capital),target.reason);
   missing.comparison.targetReason=target.reason;
   if(held.leg){
    const old=held.leg,sale=row.sellQty*old.book.bid;
    const known=position.costBasisKnown===true&&finite(position.unitCostBasisEUR)&&position.unitCostBasisEUR>=0;
    const base=known?row.sellQty*position.unitCostBasisEUR:Math.max(0,sale-(old.assetType==='stock'?fee:0));
    const value=terminal(old,row.sellQty,base,old.assetType,cache,0,position.quantity);
    Object.assign(missing.comparison,{heldStatus:'available',baseEUR:round(sale),holdNetEUR:round(value.mean-sale),holdNetPct:round(100*(value.mean-sale)/sale),
     holdP10EUR:round(value.p10-sale),taxBasisKnown:known,fromQuoteAt:old.quoteAt,fromFitAt:old.fitAt,
     validUntil:Math.min(old.quoteAt,old.book.bidAt,old.book.askAt,report.held.asOf)+120000});
   }else missing.comparison.heldReason=held.reason;
   return missing;
  }
  const leg=target.leg,metadata=target.metadata;
  const wealth=terminal(leg,row.buyQty,basis,anchor.assetType,cache),mean=wealth.mean-capital,tail=wealth.p10-capital;
  const existing=row.targetAlreadyHeld?source.positions.find(p=>p.id===row.toId):null;
  const actualTarget=existing?terminal(leg,row.buyQty,basis,anchor.assetType,cache,0,null,existing):wealth;
  const comparison=held.leg?comparisonForTerm(row,position,held.leg,leg,actualTarget,cache,report):{status:'unavailable',reason:held.reason};
  const result={horizon,horizonDays,status:'available',netEUR:round(mean),netPct:round(100*mean/capital),p10EUR:round(tail),p10Pct:round(100*tail/capital),
   capitalEUR:round(capital),quoteAt:leg.quoteAt,fitAt:leg.fitAt,quality:horizon==='3y'?'exploratory':'historical_scenario',incomeBasis:'price_only',modelId:leg.modelId,comparison};
  if(metadata.curveVersion==='native-target-terms-v1'){
   result.curveVersion=metadata.curveVersion;
   if(['limited_single_disjoint','historical_uncalibrated'].includes(metadata.validation))result.validation=metadata.validation;
  }
  for(const [field,key] of [['historyBars','historyCount'],['historySpanYears','historySpanYears'],['historyAt','historyAt'],['outcomeCount','outcomeCount'],['nonOverlappingOutcomes','nonOverlappingOutcomes'],['effectiveBlocks','effectiveBlocks'],['walkForwardCount','walkForwardCount'],['walkForwardPriceMaePct','walkForwardPriceMaePct']]){
   if(finite(metadata[key]))result[field]=metadata[key];
  }
  return result;
 });
}
function evaluate(from,to,held,target,sellQty,buyQty,source,nav,cache,existing){
 const buy=buyQty*to.book.ask,destinationBasis=buy+(target.assetType==='stock'?fee:0);
 const bought=terminal(to,buyQty,destinationBasis,target.assetType,cache,existing?0:fee,null,existing);
 const {sale,known,fromType,central,cases,worst,best,prudent}=fundSwitch(from,held,sellQty,buyQty,to.book.ask,bought,cache);
 const hurdle=Math.max(BALANCED_DEFAULTS.minIncrementEUR,sale*BALANCED_DEFAULTS.uncertaintyMarginPct/100);
 const destinationExisting=existing?Math.max(existing.marketValueEUR,existing.quantity*to.book.bid):0;
 const minNAV=nav-fee*2-Math.max(...cases.map(x=>x.soldTax))-buyQty*(to.book.ask-to.book.bid);
 const weightAfter=(destinationExisting+buyQty*to.book.bid)/minNAV;
 const profileRisk=finite(target.maxDrawdownPct)&&target.maxDrawdownPct<=25&&10000*(to.book.ask-to.book.bid)/((to.book.ask+to.book.bid)/2)<=75;
 const minReserve=nav*(source.constraints?.minCashWeight??BALANCED_DEFAULTS.minCashWeight);
 const minimumCashAfter=Math.min(...cases.map(x=>x.cash))+source.cashEUR;
 if(minimumCashAfter < -1e-8 || !(minNAV>0) || weightAfter>(source.constraints?.maxPositionWeight??BALANCED_DEFAULTS.maxPositionWeight)+1e-10)return null;
 return {targetAlreadyHeld:!!existing,targetExitFeeBasis:existing?'shared_existing_holding':'new_order',horizonDays:target.horizonDays,fromId:from.id,fromName:from.name,toId:target.isin,toName:target.name,sourceScreen:labels[target.assetType],sellQty,buyQty,
  sellBidEUR:held.book.bid,buyAskEUR:to.book.ask,amountEUR:round(sale),buyValueEUR:round(buy),holdNetEUR:round(central.hold.mean),switchNetEUR:round(central.net),incrementalEUR:round(central.delta),
  deltaMinEUR:round(worst),deltaMaxEUR:round(best),holdP10EUR:round(central.hold.p10),switchP10EUR:round(central.low),prudentDeltaEUR:round(prudent),feesNowEUR:2*fee,reserveEUR:round(central.cash),
  exitFeeBasis:'partial_sale_common_source_exit',taxBasisKnown:known,...releasedCapital(sale,buy,central,cases),taxMaxEUR:round(known?central.soldTax:terminalTax(sale,0,fromType)),quantityKnown:finite(from.quantity)&&from.quantity>0,
  quoteAt:Math.min(held.quoteAt,to.quoteAt,held.book.bidAt,held.book.askAt,to.book.bidAt,to.book.askAt),portfolioAt:source.source.collectedAt,positionWeightAfterPct:round(100*weightAfter),
  riskProfileConfirmed:profileRisk,saleVenueConfirmed:held.venueVerified===true,cashAfterEUR:round(source.cashEUR+central.cash),cashReserveTargetMet:minimumCashAfter>=minReserve-1e-8,
  decision:profileRisk&&held.venueVerified&&minimumCashAfter>=minReserve-1e-8&&worst>hurdle&&prudent>0?'conditional_review':'keep',executable:false};
}
function compareNet(a,b){
 return b.switchNetEUR-a.switchNetEUR||b.incrementalEUR-a.incrementalEUR||b.prudentDeltaEUR-a.prudentDeltaEUR||a.toId.localeCompare(b.toId);
}
const quoteClock=new Intl.DateTimeFormat('it-IT',{timeZone:'Europe/Rome',dateStyle:'short',timeStyle:'medium'});
function expiredQuoteReason(quote,now){
 const times=[quote?.bidAt,quote?.askAt].filter(at=>Number.isSafeInteger(at)&&at>0);
 if(!times.length || times.some(at=>at>now) || !times.some(at=>now-at>120000))return null;
 const oldest=Math.min(...times);
 return 'Quotazioni da aggiornare: almeno un prezzo bid/ask è del '+quoteClock.format(oldest)+' (Roma), oltre 2 minuti. Per un confronto corrente occorrono nuovi prezzi.';
}
export function calculateSwitchScenarios({source,report,heldData,heldTargetData,candidateData,targetData,now}){
 const reason='Dati insufficienti per confrontare i due strumenti sulla medesima scadenza.';
 const byPosition=(Array.isArray(source?.positions)?source.positions:[]).map(p=>({fromId:p.id,fromName:p.name,horizons:DAYS.map(horizonDays=>({horizonDays,scenarios:[],decision:'keep',
  reason:expiredQuoteReason(heldData?.rows?.[p.id]?.scenarios?.[horizonDays]?.book??heldData?.coverage?.[p.id],now)??reason}))}));
 const output={scenarios:[],byPosition,scenarioCoverage:{asOf:report?.asOf??null,examined:report?.examined??null,totalPositions:source?.positions?.length??0,qualifiedPairs:0,unavailableHorizons:[...DAYS],reason:'Dati del portafoglio, del book o del modello insufficienti.'}};
 if(!['trade-republic-session','trade-republic-export'].includes(source?.source?.kind)||!(source.source.portfolioWidgetComplete||source.source.portfolioComplete)||!age(source?.source?.collectedAt,now,900000)||!age(report?.asOf,now,120000)||!age(report?.held?.asOf,now,120000)||heldData?.asOf!==report.held.asOf||report.held.asOf>report.asOf||!Array.isArray(report.rows)||
    !Array.isArray(source.positions)||!source.positions.length||!finite(source.cashEUR)||source.positions.some(x=>!isId(x.id)||!finite(x.marketValueEUR)||x.marketValueEUR<0))return output;
 const nav=source.cashEUR+source.positions.reduce((n,v)=>n+v.marketValueEUR,0),constraints={...BALANCED_DEFAULTS,...source.constraints};
 if(!(nav>0)||![constraints.maxPositionWeight,constraints.maxTurnoverWeight,constraints.minCashWeight].every(v=>finite(v)&&v>=0&&v<=1))return output;
 const curves=new WeakMap();
 const rankingRows=Array.isArray(report.rankingRows)?report.rankingRows:report.rows;
 const inputs=new Map(DAYS.map(day=>[day,new Map()]));
 for(const r of rankingRows){
  const days=r.horizonDays,label=labels[r.assetType],screen=report.screenCoverage?.find(x=>sameName(x.name,label));
  const to=candidateData?.rows?.[r.isin]?.[days];
  if(!DAYS.includes(days)||!isId(r.isin)||r.balancedEligible!==true||candidateData?.asOf!==report.asOf||!sameName(r.sourceScreen,label)||!screen||
    !age(screen.membershipAsOf,now,86400000)||r.membershipAsOf!==screen.membershipAsOf||r.validation!=='scenario_only'||r.venueVerified!==true||r.incomeBasis!=='price_only'||
    !checkLeg(to,now)||to.quoteAt!==r.quoteAt||to.fitAt!==r.fitAt||to.book.ask!==r.ask||to.book.bid!==r.bid||to.isin!==r.isin||to.horizonDays!==days||to.assetType!==r.assetType)continue;
  inputs.get(days).set(r.isin,{r,to});
 }
 const best=new Map();
 let qualifiedPairs=0;
 for(const [i,pos] of byPosition.entries())for(const group of pos.horizons){
  const position=source.positions[i],days=group.horizonDays,held=heldData?.rows?.[pos.fromId]?.scenarios?.[days];
  const candidates=inputs.get(days),coverage={eligibleCandidates:candidates.size-Number(candidates.has(pos.fromId)),evaluatedCandidates:0,fundedCandidates:0,
   reserveQualifiedCandidates:0,existingHoldingsUnconfirmed:0,scope:'Azioni selezione 2 e ETF selezione 2. Filtri di profilo verificati su 5.000 €, rendimento ricalcolato sulle quote personali.'};
  group.coverage=coverage;group.objective='max_switch_net_same_sale';
  if(!checkLeg(held,now,false)||held.isin!==position.id||held.horizonDays!==days||!labels[held.assetType]){
   const diagnostic=heldData?.coverage?.[position.id],term=diagnostic?.terms?.[days];
   const reason=expiredQuoteReason(held?.book??diagnostic,now)??term?.reason??diagnostic?.reason??(held?'Il book o la curva del titolo detenuto non sono più validi per questo confronto.':'Book e curva del titolo detenuto assenti in questo ciclo.');
   coverage.sourceIssue={code:term?.code??(diagnostic?.status==='unavailable'?diagnostic.code:null)??'held_curve_unavailable',reason,stage:diagnostic?.stage??null,attempts:diagnostic?.attempts??null,checkedAt:diagnostic?.checkedAt??null};
   group.reason=reason;continue;
  }
  const knownQ=finite(position.quantity)&&position.quantity>0;
  const partialCap=knownQ?Math.ceil(position.quantity)-1:Math.floor(position.marketValueEUR/held.book.ask)-1;
  const sellQty=Math.floor(Math.min(partialCap,held.book.bidSize,nav*constraints.maxTurnoverWeight/held.book.bid));
  const sale=sellQty*held.book.bid;
  if(sellQty<=0||sale<constraints.minTradeEUR)continue;
  const knownBasis=position.costBasisKnown===true&&finite(position.unitCostBasisEUR)&&position.unitCostBasisEUR>=0;
  const taxAtSale=knownBasis?terminalTax(sale,sellQty*position.unitCostBasisEUR,held.assetType):0;
  const maximumTax=knownBasis?taxAtSale:terminalTax(sale,0,held.assetType);
  const reserveGap=Math.max(0,nav*constraints.minCashWeight-source.cashEUR);
  group.saleBasis={sellQty,sellBidEUR:held.book.bid,baseEUR:round(sale),saleFeeEUR:fee,saleTaxEUR:round(taxAtSale),saleProceedsEUR:round(sale-fee-taxAtSale),
   saleProceedsMinEUR:round(sale-fee-maximumTax),saleProceedsMaxEUR:round(sale-fee-taxAtSale),taxBasisKnown:knownBasis,quantityKnown:knownQ,fromQuoteAt:held.quoteAt,
   turnoverLimitPct:100*constraints.maxTurnoverWeight,positionLimitPct:100*constraints.maxPositionWeight,cashReservePct:100*constraints.minCashWeight,reserveRequiredEUR:round(reserveGap)};
  const funded=[],reserveQualified=[];
  for(const {r,to} of candidates.values()){
   if(r.isin===position.id||held.modelId!==to.modelId||Math.abs(to.quoteAt-held.quoteAt)>60000||held.gross.stampYears!==to.gross.stampYears)continue;
   const existing=source.positions.find(x=>x.id===r.isin);
   if(existing){
    const other=heldData?.rows?.[existing.id]?.scenarios?.[days];
    if(!finite(existing.quantity)||existing.quantity<=0||!existing.costBasisKnown||!finite(existing.unitCostBasisEUR)||existing.unitCostBasisEUR<0||
       !checkLeg(other,now,false)||other.isin!==r.isin||other.modelId!==to.modelId||other.assetType!==to.assetType||
       Math.abs(other.quoteAt-to.quoteAt)>60000||other.book.bid!==to.book.bid||other.book.ask!==to.book.ask){coverage.existingHoldingsUnconfirmed++;continue;}
   }
   coverage.evaluatedCandidates++;
   const destValue=existing?Math.max(existing.marketValueEUR,existing.quantity*to.book.bid):0,headroom=constraints.maxPositionWeight*(nav-maximumTax-2*fee)-destValue;
   const minBuy=Math.max(1,Math.ceil(constraints.minTradeEUR/to.book.ask));
   let outcome=null;
   for(const cashRequired of new Set([reserveGap,Math.min(reserveGap,Math.max(0,-source.cashEUR)+sale*constraints.minCashWeight)])){
    const maxBuy=Math.floor(Math.min((sale-maximumTax-2*fee-cashRequired)/to.book.ask,headroom/(to.book.bid+constraints.maxPositionWeight*(to.book.ask-to.book.bid)),to.book.askSize));
    if(minBuy>maxBuy)continue;
    const lots=new Set([minBuy,maxBuy]);
    if(existing||r.assetType==='stock')for(const f of to.gross.factors){
     const price=to.book.bid*f,gain=price-to.book.ask;if(gain===0)continue;
     const feeBasis=r.assetType==='stock'?2*fee:0;
     const kink=(feeBasis+(existing?existing.quantity*(existing.unitCostBasisEUR-price):0))/gain;
     for(const lot of [Math.floor(kink),Math.ceil(kink)])if(lot>=minBuy&&lot<=maxBuy)lots.add(lot);
    }
    for(const buyQty of lots){
     const row=evaluate(position,to,held,r,sellQty,buyQty,source,nav,curves,existing);
     if(row&&(!outcome||compareNet(row,outcome)<0))outcome=row;
    }
    if(outcome)break; // For this ISIN keep the full reserve whenever the lot permits it.
   }
   if(outcome){funded.push(outcome);if(outcome.cashReserveTargetMet)reserveQualified.push(outcome);}
  }
  coverage.fundedCandidates=funded.length;coverage.reserveQualifiedCandidates=reserveQualified.length;
  qualifiedPairs+=funded.length;
  const pool=reserveQualified.length?reserveQualified:funded;
  group.scenarios=pool.sort(compareNet).slice(0,3);
  group.decision=group.scenarios.some(s=>s.decision==='conditional_review')?'conditional_review':'keep';
  group.reserveFallback=pool===funded&&funded.length>0;
  if(group.scenarios.length)group.reason=group.reserveFallback?'Nessuna alternativa ricostituisce la riserva prevista. Solo scenari condizionali.':'Stesse quote vendute per tutte le alternative, ordinate per guadagno netto del cambio.';
  for(const row of group.scenarios){
   const prior=best.get(days);
   // For distinct source positions the change of the entire portfolio is the marginal delta.
   if(!prior||row.incrementalEUR>prior.incrementalEUR||(row.incrementalEUR===prior.incrementalEUR&&row.prudentDeltaEUR>prior.prudentDeltaEUR))best.set(days,row);
  }
 }
 output.scenarios=DAYS.map(h=>best.get(h)).filter(Boolean);
 const selected=new Set([...output.scenarios,...byPosition.flatMap(p=>p.horizons.flatMap(group=>group.scenarios))]);
 for(const scenario of selected)scenario.targetPerformance=switchTargetPerformance(scenario,{source,heldData,heldTargetData,candidateData,targetData,report,now,cache:curves});
 Object.assign(output.scenarioCoverage,{qualifiedPairs,lotSearch:'canonical_partial_sale_and_exact_purchase_breakpoints',overallObjective:'greatest_increment_vs_hold_of_single_switch',unavailableHorizons:DAYS.filter(h=>!best.has(h)),reason:output.scenarios.length?'Scenari indipendenti su lotti interi. Prezzi dei titoli, dividendi esclusi. Fiscalità italiana ipotizzata al 26%, bollo annuo 0,2%.':'Nessuna coppia con due book verificati entro 120 secondi, stime comparabili e lotti finanziabili coi proventi della vendita.'});
 return output;
}
const dayInRome=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Rome',dateStyle:'short'});
const ARCHIVE_MAX_AGE=7*86400000;
function expiresAt(sampledAt){
 const day=dayInRome.format(sampledAt);let lo=sampledAt,hi=sampledAt+26*3600000;
 while(hi-lo>1){const mid=Math.floor((lo+hi)/2);if(dayInRome.format(mid)===day)lo=mid;else hi=mid;}
 return Math.min(hi,sampledAt+86400000);
}
function portfolioKey(s){
 if(!Array.isArray(s?.positions)||!Number.isSafeInteger(s?.source?.collectedAt))return null;
 const positions=s.positions.map(p=>[p.id,finite(p.quantity)?p.quantity:null,p.costBasisKnown===true?p.unitCostBasisEUR:null]).sort((a,b)=>String(a[0]).localeCompare(String(b[0])));
 if(new Set(positions.map(p=>p[0])).size!==positions.length||positions.some(p=>!isId(p[0])))return null;
 // Without verified quantities, only the identical original portfolio observation can qualify.
 const observation=positions.some(p=>p[1]===null)?s.source.collectedAt:null;
 return createHash('sha256').update(JSON.stringify([s.source.kind,s.source.scope,s.source.portfolioWidgetComplete===true,s.source.portfolioComplete===true,s.cashEUR,observation,positions])).digest('hex');
}
export function comparisonArchiveTimeValid(record,now){
 const at=record?.sampledAt;
 const expiry=record?.archiveUntil;
 return expiry!==undefined?
  Number.isSafeInteger(expiry)&&expiry<=at+ARCHIVE_MAX_AGE&&expiry>at&&age(at,now,ARCHIVE_MAX_AGE)&&now<expiry:
  age(at,now,86400000)&&now<record?.validUntil&&dayInRome.format(at)===dayInRome.format(now);
}
function recentTriple(record,id,days,now){
 const rows=record?.scenarios,at=record?.sampledAt;
 return comparisonArchiveTimeValid(record,now)&&Array.isArray(rows)&&rows.length===3&&new Set(rows.map(s=>s.toId)).size===3&&
  rows.every(s=>s.fromId===id&&s.horizonDays===days&&isId(s.toId)&&s.portfolioAt===record.portfolioAt&&age(s.quoteAt,at,120000)&&s.executable===false);
}
export function collectSwitchHistory(snapshot,inputs,now){
 const signature=portfolioKey(snapshot),groups={},portfolios={};
 const result=()=>{
  const latest=entry=>Math.max(...Object.values(entry.groups).map(group=>group.sampledAt));
  const retained=Object.fromEntries(Object.entries(portfolios).sort((a,b)=>latest(b[1])-latest(a[1])).slice(0,8));
  return {schema:2,signature,groups,portfolios:retained};
 };
 // A temporary acquisition with missing quantities has a different fingerprint.
 // Keep each dated analysis separately so it can reappear only after an exact
 // match of every portfolioKey input. Never fill quantities or cash from history.
 const retain=(key,entries)=>{
  if(!/^[a-f0-9]{64}$/.test(key||'') || !entries || typeof entries!=='object')return;
  const saved=portfolios[key]?.groups??{};
  for(const [groupKey,record] of Object.entries(entries)){
   const [id,day,...extra]=groupKey.split('|'),days=Number(day);
   if(extra.length || !isId(id) || !DAYS.includes(days) || !recentTriple(record,id,days,now))continue;
   if(!saved[groupKey] || saved[groupKey].sampledAt<record.sampledAt)saved[groupKey]={...record,archiveUntil:record.archiveUntil??record.sampledAt+ARCHIVE_MAX_AGE};
  }
  if(Object.keys(saved).length)portfolios[key]={groups:saved};
 };
 const old=inputs?.history;
 if(old?.schema===2)for(const [key,entry] of Object.entries(old.portfolios||{}))retain(key,entry?.groups);
 if(old?.schema===1 || old?.schema===2)retain(old.signature,old.groups);
 if(!signature)return result();
 const ids=new Set(snapshot.positions.map(p=>p.id));
 const add=(id,days,record)=>{const key=id+'|'+days;
  if(ids.has(id)&&DAYS.includes(days)&&recentTriple(record,id,days,now)&&(!groups[key]||groups[key].sampledAt<record.sampledAt))groups[key]=record;
 };
 for(const [key,entry] of Object.entries(portfolios[signature]?.groups||{})){const [id,h]=key.split('|');add(id,Number(h),entry);}
 for(const candidate of [inputs?.priorSnapshot,snapshot]){
  if(!candidate||portfolioKey(candidate)!==signature||!age(candidate.generatedAt,now,ARCHIVE_MAX_AGE))continue;
  const until=expiresAt(candidate.generatedAt);
  for(const pos of candidate.reallocation?.byPosition||[])for(const group of pos.horizons||[]){
   if(group.scenarios?.length!==3)continue;
   add(pos.fromId,group.horizonDays,{sampledAt:candidate.generatedAt,portfolioAt:candidate.source.collectedAt,validUntil:until,archiveUntil:candidate.generatedAt+ARCHIVE_MAX_AGE,scenarios:group.scenarios,...(group.objective==='max_switch_net_same_sale'?{objective:group.objective,saleBasis:group.saleBasis,coverage:group.coverage,reserveFallback:group.reserveFallback}: {})});
  }
 }
 retain(signature,groups);
 return result();
}
function archivedPerformance(row){
 const reason='Lo snapshot storico non contiene questo confronto ai prezzi originari.';
 return missingPerformanceTable(row,reason).map(missing=>{
  const saved=row.targetPerformance?.find(term=>term.horizon===missing.horizon&&term.horizonDays===missing.horizonDays);
  return saved?{...saved,comparison:saved.comparison??missing.comparison}:missing;
 });
}
export function includeLastComparisons(snapshot,inputs,now){
 const archive=collectSwitchHistory(snapshot,inputs,now);
 for(const p of snapshot.reallocation?.byPosition||[])for(const group of p.horizons||[]){
  if(group.scenarios.length)continue;
  const entry=archive.groups[p.fromId+'|'+group.horizonDays];if(!entry)continue;
  group.lastComparison={...(entry.objective==='max_switch_net_same_sale'?{objective:entry.objective,saleBasis:entry.saleBasis,coverage:entry.coverage,reserveFallback:entry.reserveFallback}:{}),status:'last_observed',sampledAt:entry.sampledAt,portfolioAt:entry.portfolioAt,validUntil:entry.validUntil,archiveUntil:entry.archiveUntil,
   reason:'Ultime previsioni disponibili ai prezzi della rilevazione indicata. Aggiorna le quotazioni prima di rivalutare un cambio.',scenarios:entry.scenarios.map(s=>({...s,decision:'keep',executable:false,targetPerformance:archivedPerformance(s)}))};
 }
 return archive;
}
export async function readSwitchInputs(pushRoot){
 const read=async file=>{try{return JSON.parse(await fs.readFile(file,'utf8'));}catch(e){if(e.code==='ENOENT'||e instanceof SyntaxError)return null;throw e;}};
 const dir=path.join(path.dirname(pushRoot),'mobile','private');
 const [generation,history,priorSnapshot]=await Promise.all([readMarketGeneration(pushRoot),read(path.join(dir,'switch-history.json')),read(path.join(dir,'portfolio-snapshot.json'))]);
 return {...generation,history,priorSnapshot};
}
