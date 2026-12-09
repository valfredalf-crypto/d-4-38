import {prepareWeekly} from './balanced-holdings.mjs';
import {privatePathScenario} from './balanced-paths.mjs';

export const targetTerms = [[30,'1m'],[183,'6m'],[365,'1y'],[1095,'3y']];
const terms = new Map([[7,'1w'],[91,'3m'],...targetTerms]);
const targetKeys = new Set(targetTerms.map(([,key])=>key));
const unavailable = (reasonCode,reason)=>({status:'unavailable',reasonCode,reason});

function walkForward(model,hist,key,assetType,at){
  // Backward, disjoint test intervals. Train as of each origin. The recorded
  // error concerns gross price changes, because historical trade books are absent.
  let limit=hist.times.findLastIndex(t=>t<=at),count=0,error=0;
  for(let origin=limit-1;origin>=hist.feature && count<12;origin--){
    const end=model.terminalIndex(hist,origin,key,limit);
    if(end<0||hist.bad[end]!==hist.bad[origin]||!(hist.close[origin]>0)||!(hist.close[end]>0))continue;
    const trained=model.fit(hist,key,{asOf:hist.times[origin],assetType});
    if(trained?.status!=='available')continue;
    const predicted=trained.factors.reduce((sum,v)=>sum+v,0)/trained.factors.length;
    error+=100*Math.abs(predicted-hist.close[end]/hist.close[origin]);count++;limit=origin;
  }
  return {walkForwardCount:count,walkForwardPriceMaePct:count?error/count:null};
}

export function candidateTermFits(model,isin,chart,at,assetType){
  const hist=prepareWeekly(model,isin,chart,at),fits={};
  for(const [days,key] of terms){
    if(hist?.status!=='prepared'){
      fits[days]=unavailable(hist?.code||'history_unverified',hist?.reason||'Storico settimanale EUR della sede incompleto o non verificato.');
      continue;
    }
    const f=model.fit(hist,key,{asOf:at,assetType});
    if(f?.status!=='available'){
      fits[days]=unavailable(f?.code||'insufficient_history',f?.reason||'Orizzonti storici conclusi insufficienti.');
      continue;
    }
    fits[days]=targetKeys.has(key)?{...f,...walkForward(model,hist,key,assetType,at)}:f;
  }
  return fits;
}

export function targetLeg(fit,quote,pricing){
  if(fit?.status!=='available')return fit?.status==='unavailable'?fit:unavailable('missing_fit','Stima storica non disponibile.');
  if(pricing?.status!=='available')return unavailable(pricing?.code||'unverified_price',pricing?.reason||'Prezzo o scala rispetto allo storico non verificati.');
  const path=privatePathScenario(fit,quote,pricing,true);
  if(!path)return unavailable('inconsistent_curve','Distribuzione, book o identità non coerenti.');
  return {...path,status:'available',curveVersion:'native-target-terms-v1',calibrated:false,historyAt:fit.historyAt,historyCount:fit.historyCount,
    historySpanYears:fit.historySpanYears,outcomeCount:fit.outcomeCount,nonOverlappingOutcomes:fit.nonOverlappingOutcomes,
    effectiveBlocks:fit.effectiveBlocks,walkForwardCount:fit.walkForwardCount,walkForwardPriceMaePct:fit.walkForwardPriceMaePct,
    validation:fit.nonOverlappingOutcomes<=1?'limited_single_disjoint':'historical_uncalibrated'};
}
