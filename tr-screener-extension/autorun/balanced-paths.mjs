// The pinned ALGSTO engine compresses its return distribution into 48 equally weighted terminal mid-price ratios.
const horizon = new Map([['1w',[7,7/365.25]],['1m',[30,1/12]],['3m',[91,.25]],['6m',[183,.5]],['1y',[365,1]],['3y',[1095,3]]]);
export function privatePathScenario(fit, quote, result, venueVerified) {
  const term=horizon.get(fit?.key);
  if(!term || fit.status!=='available' || result?.status!=='available' || fit.isin!==quote?.isin ||
     result.isin!==fit.isin || result.key!==fit.key || result.modelId!==fit.modelId ||
     quote.currency!=='EUR' || quote.exchange!==fit.historyExchange || result.exchange!==quote.exchange ||
     !Number.isSafeInteger(result.quoteAt) || result.quoteAt!==Math.min(quote.bidAt,quote.askAt) ||
     !Number.isFinite(quote.bid) || !Number.isFinite(quote.ask) || quote.bid<=0 || quote.ask<quote.bid ||
     ![quote.bidSize,quote.askSize].every(v=>Number.isFinite(v)&&v>0))return null;
  const factors=fit.factors;
  if(!Array.isArray(factors) || factors.length!==48 || !factors.every(v=>Number.isFinite(v)&&v>0) ||
     !Number.isFinite(fit.dividendYield) || fit.dividendYield<0)return null;
  const ordered=[...factors].sort((a,b)=>a-b),[horizonDays,stampYears]=term;
  const {bid,ask,bidAt,askAt,bidSize,askSize,currency,exchange}=quote;
  return {isin:fit.isin,modelId:fit.modelId,assetType:fit.assetType,horizonDays,capitalEUR:result.capitalEUR,
    quoteAt:result.quoteAt,fitAt:fit.fitAt,book:{bid,ask,bidAt,askAt,bidSize,askSize,currency,exchange},venueVerified:venueVerified===true,
    netEUR:result.meanNetEUR,p10EUR:result.p10NetEUR,probability:result.probabilityProfitPct/100,
    gross:{kind:'terminal_mid_ratio',factors:ordered,mean:ordered.reduce((sum,v)=>sum+v,0)/ordered.length,
      p10:ordered[Math.ceil(.1*ordered.length)-1],stampYears,dividendYield:fit.dividendYield,incomeBasis:fit.incomeBasis,
      dividendCoverage:fit.dividendCoverage}};
}
