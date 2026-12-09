// Source shared by the standalone CommonJS validator and the screener IIFE.
const ALGSTO_ENGINE = (() => {
  'use strict';
  const modelId = 'algsto-whs-eur-1.0.0';
  const DAY = 86400000, YEAR = DAY * 365.25, bins = 48;
  const screenHorizons = ['1w','3m','6m','1y'];
  const horizon = { '1w':[5,1,7/365.25], '1m':[21,4,1/12], '3m':[63,13,.25], '6m':[126,26,.5], '1y':[252,52,1], '3y':[756,156,3] };
  const windows = [[1,.25],[3,.35],[5,.4]];
  const finite = Number.isFinite;
  const no = (code, reason) => ({status:'unavailable',modelId,code,reason});
  const time = x => typeof x === 'string' ? Date.parse(x) : x;
  const sum = a => a.reduce((v,x)=>v+x,0);
  function lastAt(times,cut,limit=times.length-1) {
    let lo=0, hi=Math.min(times.length,limit+1);
    while(lo<hi){const mid=(lo+hi)>>1;if(times[mid]<=cut)lo=mid+1;else hi=mid;}
    return lo-1;
  }
  function terminalIndex(hist,origin,key,limit=hist.times.length-1) {
    const {times,cadence}=hist;
    if(!horizon[key] || !Number.isInteger(origin) || origin<0 || origin>=limit || limit>=times.length)return -1;
    if(key==='1m'||key==='3y'){
      // One/36 calendar months. Clamp month-end, then use the closest actually
      // observed close. An outcome is never counted before contractual maturity.
      const d=new Date(times[origin]),day=d.getUTCDate();
      d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()+(key==='1m'?1:36));
      const lastDay=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate();
      d.setUTCDate(Math.min(day,lastDay));const maturity=d.getTime();
      if(maturity>times[limit])return -1;
      const before=lastAt(times,maturity,limit),after=before+1;
      const near=after<=limit&&times[after]-maturity<maturity-times[before]?after:before;
      return near>origin && Math.abs(times[near]-maturity)<=4*DAY?near:-1;
    }
    if(cadence==='daily'){
      const index=origin+horizon[key][0], targetDays=horizon[key][2]*365.25;
      if(index>limit || Math.abs((times[index]-times[origin])/DAY-targetDays)>Math.max(4,.08*targetDays))return -1;
      return index;
    }
    const target=times[origin]+horizon[key][1]*7*DAY;
    const before=lastAt(times,target,limit),after=before+1;
    const near=after<=limit&&target-times[before]>times[after]-target?after:before;
    return near>origin&&Math.abs(times[near]-target)<=2*DAY?near:-1;
  }
  function prepare(input) {
    if (!input || input.currency!=='EUR') return no('currency','Storico in EUR non verificato');
    if (!['daily','weekly'].includes(input.cadence||'daily')) return no('cadence','Frequenza della serie non supportata');
    const raw=input.priceBasis==='unadjusted_price' && input.splitCoverage==='observed' && Array.isArray(input.splits);
    const native=['native_price_observed','provider_price_observed'].includes(input.priceBasis);
    if (native && ((input.priceBasis==='native_price_observed'&&!input.exchange)||
        (input.priceBasis==='provider_price_observed'&&!input.historySource&&!input.source)||
        (input.dividendCoverage==='observed'&&input.cashEventsVerified!==true)||
        (input.dividendCoverage==='accumulating'&&input.accumulationVerified!==true)))
      return no('native_basis','Fonte dello storico o trattamento delle distribuzioni non documentati');
    if (!native && !raw && input.priceBasis!=='split_adjusted_price') return no('price_basis','Rettifiche split o base di prezzo non verificate');
    if (!/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(input.isin||'')) return no('identity','Identità ISIN non verificata');
    if (!Array.isArray(input.bars)) return no('history','Storico assente');
    const cadence=input.cadence||'daily', annual=cadence==='daily'?252:52, feature=cadence==='daily'?63:13;
    const dividendCoverage=input.dividendCoverage||'unknown';
    if (!['unknown','observed','accumulating'].includes(dividendCoverage) || dividendCoverage==='observed'&&!Array.isArray(input.dividends))
      return no('distribution_basis','Copertura delle distribuzioni non documentata');
    const splitEvents=(raw?input.splits:[]).map(x=>({t:time(x.t),ratio:x.ratio})).sort((a,b)=>a.t-b.t);
    if (splitEvents.some(x=>!finite(x.t))) return no('split_dates','Date degli split mancanti');
    const series=input.bars.map(x=>Array.isArray(x)?{t:time(x[0]),close:x[1],verifiedMove:false}:{t:time(x.t),close:x.close,verifiedMove:x.verifiedMove===true}).sort((a,b)=>a.t-b.t);
    const unique=[];
    for(const bar of series) {
      const prev=unique[unique.length-1];
      if(prev && prev.t===bar.t) {
        if(prev.close!==bar.close)prev.conflicted=true;
      } else unique.push(bar);
    }
    const times=[],close=[],reference=[],bad=[],vol=[],momentum=[],logSum=[0],squareSum=[0],factors=[],segmentStart=[];
    let si=0, factor=1, flags=0, segment=0;
    for(const bar of unique) {
      if(!finite(bar.t)) return no('bar_time','Orario di disponibilità della chiusura mancante');
      const i=times.length;
      while(si<splitEvents.length && splitEvents[si].t<=bar.t) {
        const split=splitEvents[si++];factor=finite(split.ratio)&&split.ratio>0?factor*split.ratio:NaN;
      }
      const p=bar.close*factor, good=!bar.conflicted&&finite(bar.close)&&bar.close>0&&finite(p)&&p>0;
      const lr=i&&good&&close[i-1]>0?Math.log(p/close[i-1]):0;
      const gap=i&&bar.t-times[i-1]>(cadence==='daily'?12:20)*DAY;
      // Native price-only history can contain unverified corporate actions.
      // Resume entirely AFTER a suspect break; never infer or repair a split.
      const magnitude=Math.exp(Math.abs(lr));
      const splitLike=native && !bar.verifiedMove && (magnitude>=1.35 ||
        magnitude>=1.21 && [1.25,4/3].some(r=>Math.abs(Math.log(magnitude/r))<=.035));
      if(!good || i&&(!(close[i-1]>0)||gap||(Math.abs(lr)>Math.log(3)&&!bar.verifiedMove)||splitLike)){
        flags++;
        if(native)segment=i;
      }
      segmentStart.push(segment);
      times.push(bar.t);reference.push(bar.close);close.push(good?p:NaN);bad.push(flags);factors.push(factor);
      logSum.push(logSum[i]+lr);squareSum.push(squareSum[i]+lr*lr);
      if(i>=feature && good && close[i-feature]>0 && bad[i]===bad[i-feature]) {
        const m=(logSum[i+1]-logSum[i-feature+1])/feature;
        const variance=(squareSum[i+1]-squareSum[i-feature+1])/feature-m*m;
        const sd=Math.sqrt(Math.max(0,variance));vol.push(sd);
        const short=cadence==='daily'?21:4;
        momentum.push(Math.max(-3,Math.min(3,Math.log(p/close[i-short])/Math.max(.0001,sd*Math.sqrt(short)))));
      } else {vol.push(null);momentum.push(null);}
    }
    const dividends=(input.dividends||[]).map(x=>Array.isArray(x)?{t:time(x[0]),amount:x[1]}:{t:time(x.t),amount:x.amountEUR}).sort((a,b)=>a.t-b.t);
    if(dividends.some(x=>!finite(x.t)))return no('dividend_dates','Data della distribuzione mancante');
    return {status:'prepared',modelId,isin:input.isin,cadence,annual,feature,times,close,reference,bad,vol,momentum,factors,
      dividendCoverage,dividends,splitEvents,segmentStart,exchange:input.exchange||null,priceBasis:input.priceBasis,historySource:input.historySource||input.source||null};
  }

  // Bins contain conditional means, not single percentile representatives.
  // This preserves the distribution mean and bounds the browser payload.
  function compress(scenarios) {
    scenarios.sort((a,b)=>a.r-b.r);
    const results=[];let mass=0, value=0;
    for(const scenario of scenarios) {
      let w=scenario.w;
      while(w>1e-14) {
        const part=Math.min(w,1/bins-mass);value+=part*scenario.r;mass+=part;w-=part;
        if(mass>=1/bins-1e-14){results.push(value/mass);mass=0;value=0;}
      }
    }
    if(mass>1e-10)results.push(value/mass);
    return results.map(n=>Number(n.toPrecision(10)));
  }
  function fit(hist,key,opts={}) {
    if(!hist || hist.status!=='prepared')return hist?.status==='unavailable'?hist:no('history','Storico non preparato');
    const asOf=time(opts.asOf);if(!finite(asOf)||!horizon[key])return no('horizon','Data o durata non valida');
    const {times,close,reference,vol,momentum,bad,annual,feature,cadence}=hist;
    const end=lastAt(times,asOf), h=horizon[key][cadence==='daily'?0:1];
    if(end<feature+h+8 || !(reference[end]>0) || !finite(vol[end]))return no('support','Storico recente insufficiente o discontinuo');
    const first=hist.segmentStart[end]||0;
    const today=times[end], totalYears=(today-times[first])/YEAR;
    const pools=[],windowCoverage=[];
    for(const [years,prior] of windows) {
      const covered=totalYears>=years*.95 || (key==='3y' && years===5 && totalYears>3);
      if(!covered){windowCoverage.push({years,used:false,origins:0});continue;}
      const start=Math.max(first+feature,lastAt(times,today-years*YEAR-1)+1);
      const pool=[];
      for(let origin=start;origin<end;origin++) {
        const t=terminalIndex(hist,origin,key,end);
        if(t<0 || vol[origin]===null || bad[t]!==bad[origin] || !(close[origin]>0))continue;
        const r=close[t]/close[origin];
        if(!(r>0)||!finite(r))continue;
        const distance=Math.abs(Math.log((vol[origin]+.0001)/(vol[end]+.0001)))+
          .25*Math.abs(momentum[origin]-momentum[end]);
        const age=(today-times[t])/YEAR;
        pool.push({origin,terminal:t,r,w:Math.pow(.5,age/2)*(.35+.65/(1+distance))});
      }
      const used=pool.length>=8;
      windowCoverage.push({years,used,origins:pool.length});
      if(used)pools.push({years,prior,pool,mass:sum(pool.map(s=>s.w))});
    }
    if(!pools.length)return first>0
      ? no('native_break','Storico comparabile dopo una discontinuità insufficiente per questa durata')
      : no('windows','Nessuna finestra storica con almeno otto orizzonti conclusi e confrontabili');
    // Overlapping lookback pools reference the SAME historical origin.
    const normalized=sum(pools.map(p=>p.prior)), weights=new Map();
    for(const p of pools)for(const e of p.pool){
      const w=e.w/p.mass*p.prior/normalized, prior=weights.get(e.origin);
      if(prior)prior.w+=w;else weights.set(e.origin,{origin:e.origin,terminal:e.terminal,r:e.r,w});
    }
    const scenarios=[...weights.values()];
    let independent=0,until=-1;
    for(const s of [...scenarios].sort((a,b)=>a.terminal-b.terminal||a.origin-b.origin)){
      if(s.origin>=until){independent++;until=s.terminal;}
    }
    const eff=1/(sum(scenarios.map(s=>s.w*s.w))*h);
    const rawMean=sum(scenarios.map(s=>s.r*s.w)), shrink=eff/(eff+8);
    const target=1+shrink*(rawMean-1);
    for(const s of scenarios)s.r*=target/rawMean;
    let dividendYield=0, incomeCoverage=hist.dividendCoverage;
    if(incomeCoverage==='accumulating'&&hist.dividends.some(x=>x.t<=today&&x.amount>0))incomeCoverage='unknown';
    if(incomeCoverage==='observed') {
      let invalid=false;
      for(const p of pools){
        let yieldSum=0;
        for(const d of hist.dividends){
          if(d.t>today)break;
          if(d.t<=today-p.years*YEAR)continue;
          const i=lastAt(times,d.t-1);
          if(i<0||!(reference[i]>0)||!finite(d.amount)||d.amount<0){invalid=true;break;}
          let scale=1;
          if(hist.priceBasis==='unadjusted_price')
            for(const split of hist.splitEvents)if(split.t>times[i]&&split.t<=d.t)scale*=split.ratio;
          yieldSum+=d.amount*scale/reference[i];
        }
        dividendYield+=p.prior/normalized*yieldSum/p.years*horizon[key][2];
      }
      if(invalid||!finite(dividendYield)){dividendYield=0;incomeCoverage='unknown';}
    }
    const factors=compress(scenarios);
    if(factors.length!==bins||factors.some(r=>!(r>0)||!finite(r)))return no('distribution','Distribuzione non disponibile');
    return {status:'available',modelId,isin:hist.isin,key,horizonId:key,cadence,stepCount:h,horizonSessions:cadence==='daily'?h:null,
      yearsUsed:pools.map(p=>p.years),windowCoverage,historyAt:today,historyCount:end+1,fitAt:asOf,
      historySpanYears:+totalYears.toFixed(3),outcomeCount:scenarios.length,nonOverlappingOutcomes:independent,
      referenceCloseEUR:reference[end],priceBasis:hist.priceBasis,historyExchange:hist.exchange,segmentStartAt:times[first],historySource:hist.historySource,assetType:opts.assetType||null,
      effectiveBlocks:+eff.toFixed(2),quality:['native_price_observed','provider_price_observed'].includes(hist.priceBasis)?'native_adjustments_unverified':eff<4?'limited':'historical_uncalibrated',factors,dividendYield,
      dividendCoverage:incomeCoverage,incomeBasis:incomeCoverage==='unknown'?'price_only':'price_plus_cash_dividends'};
  }

  function basis(f,opts) {
    if(!f || f.status!=='available')return f?.status==='unavailable'?f:no('fit','Stima storica non disponibile');
    const asOf=time(opts.asOf),capital=opts.capital,assetType=opts.assetType||f.assetType;
    if(f.modelId!==modelId||!horizon[f.key]||!Array.isArray(f.factors)||f.factors.length!==bins||
       f.factors.some(x=>!(x>0)||!finite(x))||!finite(f.dividendYield)||f.dividendYield<0||!finite(f.historyAt)||
       !finite(f.fitAt)||!(f.referenceCloseEUR>0)||!finite(f.referenceCloseEUR))return no('fit_integrity','Record modello incompleto o incompatibile');
    if(!finite(asOf)||asOf<f.fitAt||asOf<f.historyAt||asOf-f.historyAt>(f.cadence==='weekly'?12:7)*DAY)return no('fit_stale','Storico scaduto, futuro o non ancora disponibile alla data richiesta');
    if(!(capital>2)||!finite(capital)||!['stock','etf'].includes(assetType)||f.assetType&&assetType!==f.assetType)
      return no('investment','Capitale o tipo di strumento non coerente');
    let bid,ask,quoteAt,exchange,valuation;
    if(opts.mode==='backtest'||opts.mode==='last_close'){
      const spread=opts.spreadBps/10000;
      if(!finite(opts.spreadBps)||spread<0||spread>=2)return no('spread','Spread di scenario richiesto');
      bid=f.referenceCloseEUR*(1-spread/2);ask=f.referenceCloseEUR*(1+spread/2);
      quoteAt=f.historyAt;exchange=null;valuation=opts.mode;
    }else{
      const q=opts.quote;
      if(opts.marketOpen===false||!q||q.currency!=='EUR'||!q.exchange||!finite(q.bid)||!finite(q.ask)||!(q.bid>0)||q.ask<q.bid)
        return no('quote','Bid/ask EUR eseguibili non verificati');
      if(![q.bidAt,q.askAt].every(t=>finite(t)&&t<=asOf&&asOf-t<=120000)||Math.abs(q.bidAt-q.askAt)>60000)
        return no('quote_stale','Bid e ask scaduti, futuri o non sincronizzati');
      if((q.isin&&q.isin!==f.isin)||(f.historyExchange&&q.exchange!==f.historyExchange&&q.isin!==f.isin))return no('identity','ISIN della quotazione non coerente');
      ({bid,ask,exchange}=q);quoteAt=Math.min(q.bidAt,q.askAt);valuation='live';
      if(Math.abs(Math.log((bid+ask)/2/f.referenceCloseEUR))>Math.log(1.25))return no('scale','Scarto oltre la soglia del 25% dalla chiusura in EUR: verificare scala, split e identità');
    }
    return {status:'available',asOf,capital,assetType,bid,ask,quoteAt,exchange,valuation,mid:(bid+ask)/2};
  }
  function payoff(f,b,future,dividend) {
    const qty=(b.capital-1)/b.ask,proceeds=qty*future*b.bid/b.mid;
    const taxable=proceeds-(b.assetType==='stock'?b.capital+1:b.capital-1);
    const gainTax=.26*Math.max(0,taxable), stamp=qty*future*.002*horizon[f.key][2];
    const netPriceOnly=proceeds-1-gainTax-stamp-b.capital;
    const netDividend=qty*dividend*(b.assetType==='stock'?.85*.74:.74);
    return {netPriceOnly,net:netPriceOnly+netDividend};
  }
  function price(f,opts={}) {
    const b=basis(f,opts);if(b.status!=='available')return b;
    const future=f.factors.map(s=>s*b.mid),targetPriceEUR=sum(future)/bins;
    const dv=b.mid*f.dividendYield;
    const net=[],priceOnly=[];
    for(const v of future){const r=payoff(f,b,v,dv);net.push(r.net);priceOnly.push(r.netPriceOnly);}
    function metrics(array) {
      array.sort((a,b)=>a-b);
      const mean=sum(array)/bins,tail=array[Math.ceil(.1*bins)-1];
      return [mean,100*mean/b.capital,100*array.filter(x=>x>0).length/bins,tail,100*tail/b.capital];
    }
    const [meanNetEUR,meanNetPct,probabilityProfitPct,p10NetEUR,p10NetPct]=metrics(net);
    const [meanNetPriceOnlyEUR,meanNetPriceOnlyPct,probabilityProfitPriceOnlyPct,p10NetPriceOnlyEUR,p10NetPriceOnlyPct]=metrics(priceOnly);
    return {status:'available',modelId,isin:f.isin,key:f.key,priceBasis:f.priceBasis,historyExchange:f.historyExchange,referenceCloseEUR:f.referenceCloseEUR,valuation:b.valuation,quality:f.quality,cadence:f.cadence,
      yearsUsed:f.yearsUsed,windowCoverage:f.windowCoverage,stepCount:f.stepCount,historyCount:f.historyCount,historyAt:f.historyAt,
      effectiveBlocks:f.effectiveBlocks,entryAsk:b.ask,quoteAt:b.quoteAt,currency:'EUR',exchange:b.exchange,capitalEUR:b.capital,
      incomeBasis:f.incomeBasis,dividendCoverage:f.dividendCoverage,grossCashDividendEURPerShare:dv,
      targetPriceEUR,priceReturnPct:(targetPriceEUR/b.ask-1)*100,meanNetEUR,meanNetPct,probabilityProfitPct,p10NetEUR,p10NetPct,
      meanNetPriceOnlyEUR,meanNetPriceOnlyPct,probabilityProfitPriceOnlyPct,p10NetPriceOnlyEUR,p10NetPriceOnlyPct};
  }
  function realized(f,opts,terminalMidEUR,grossDividendsEURPerShare=0) {
    const b=basis(f,opts);if(b.status!=='available')return b;
    if(!finite(terminalMidEUR)||!(terminalMidEUR>0)||!finite(grossDividendsEURPerShare)||grossDividendsEURPerShare<0)
      return no('outcome','Prezzo finale o distribuzioni non verificati');
    const v=payoff(f,b,terminalMidEUR,grossDividendsEURPerShare);
    return {status:'available',netEUR:v.net,netPct:v.net/b.capital*100,netPriceOnlyEUR:v.netPriceOnly,
      netPriceOnlyPct:v.netPriceOnly/b.capital*100,priceReturnPct:(terminalMidEUR/b.ask-1)*100};
  }
  function baseline(f,opts={}) {
    if(!f || f.status!=='available')return f?.status==='unavailable'?f:no('fit','Stima storica non disponibile');
    const result=price({...f,factors:Array(bins).fill(1)},opts);
    return {...result,baselineId:'flat_mid_same_costs_and_estimated_cash'};
  }
  const estimate=(history,key,options)=>price(fit(history,key,options),options);
  const priceAtClose=(f,opts)=>price(f,{...opts,mode:'last_close'});
  return Object.freeze({modelId,horizons:Object.freeze(screenHorizons),portfolioHorizons:Object.freeze(['1m','3m','6m','1y','3y']),prepare,terminalIndex,fit,price,priceAtClose,baseline,estimate,realized});
})();
if (typeof module !== 'undefined' && module.exports) module.exports = ALGSTO_ENGINE;
