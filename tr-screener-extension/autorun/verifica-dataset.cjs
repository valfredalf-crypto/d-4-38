'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
  function pgNormalCdf(z) {
    if (z === 0) return 0.5;
    if (z === Infinity) return 1;
    if (z === -Infinity) return 0;
    const t = 1 / (1 + 0.2316419 * Math.abs(z));
    const p = 0.3989422804014327 * Math.exp(-z * z / 2) * t *
      (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
    return Math.max(0, Math.min(1, z > 0 ? 1 - p : p));
  }

  function pgNetDistribution({ grossMedian, taxBasis, sigma, capital = 5000,
    taxRate = 0.26, spread = 0, buyFee = 1, sellFee = 1, deductibleFees = false, postTaxCost = 0 } = {}) {
    if (![grossMedian, taxBasis, sigma, capital, taxRate, spread, buyFee, sellFee, postTaxCost].every(Number.isFinite) ||
        !(grossMedian > 0) || !(taxBasis > 0) || sigma < 0 || !(capital > buyFee) ||
        buyFee < 0 || sellFee < 0 || postTaxCost < 0 || taxRate < 0 || taxRate > 1 || spread < 0 || spread >= 1) return null;
    const invested = 1 - buyFee / capital;
    const medianFinal = grossMedian * invested * (1 - spread);
    const basis = taxBasis * invested + (deductibleFees ? (buyFee + sellFee) / capital : 0);
    const exitCost = sellFee / capital;
    const lnMedian = Math.log(medianFinal);
    const meanFinal = Math.exp(lnMedian + sigma * sigma / 2);
    // postTaxCost is a fraction of initial capital, charged AFTER tax, never deductible.
    const netAt = (value) => value - 1 - exitCost - postTaxCost - taxRate * Math.max(0, value - basis);
    let expectedTax, probabilityProfit, breakEven;
    if (sigma === 0) {
      expectedTax = taxRate * Math.max(0, medianFinal - basis);
      probabilityProfit = netAt(medianFinal) > 0 ? 1 : 0;
    } else {
      const d2 = (lnMedian - Math.log(basis)) / sigma;
      expectedTax = taxRate * Math.max(0, meanFinal * pgNormalCdf(d2 + sigma) - basis * pgNormalCdf(d2));
      if (1 + exitCost + postTaxCost <= basis) breakEven = 1 + exitCost + postTaxCost;
      else if (taxRate === 1) breakEven = Infinity;
      else breakEven = (1 + exitCost + postTaxCost - taxRate * basis) / (1 - taxRate);
      probabilityProfit = breakEven === Infinity ? 0 : pgNormalCdf((lnMedian - Math.log(breakEven)) / sigma);
    }
    const meanNet = meanFinal - 1 - exitCost - postTaxCost - expectedTax;
    const medianNet = netAt(medianFinal);
    const p10Net = netAt(Math.exp(lnMedian - 1.2815515655446004 * sigma));
    const p90Net = netAt(Math.exp(lnMedian + 1.2815515655446004 * sigma));
    if (![meanFinal, expectedTax, meanNet, medianNet, p10Net, p90Net, probabilityProfit].every(Number.isFinite)) return null;
    return { meanNet, medianNet, p10Net, p90Net, probabilityProfit, expectedTax,
      meanNetEur: meanNet * capital, medianNetEur: medianNet * capital,
      capital, medianFinal, meanFinal, taxBasis: basis, exitCost, postTaxCost, spread, sigma,
      assumptions: 'Lognormal distribution conditional on existing median forecast; predictive skill not established' };
  }
const base=process.argv[2] || __dirname;
const {beginDatasetSlot,recordDatasetComparison,failureReceipt}=require('./dataset-slot.cjs');
const execution=beginDatasetSlot(base);
if(execution.status!=='claimed'){console.log(JSON.stringify(execution.existing?{...execution.existing,runStatus:execution.status,slotAt:execution.slotAt}:{runStatus:execution.status,slotAt:execution.slotAt}));process.exit(0);}
failureReceipt(base,execution);
const dir=path.join(base,'esportazioni');
const ids=fs.readdirSync(dir).filter(n=>/^trade-republic-exp-\d+-[a-z0-9]+\.json$/.test(n)).map(n=>n.slice(15,-5)).filter(id=>fs.existsSync(path.join(dir,'.partial-'+id,'receipt.json'))).sort((a,b)=>Number(b.split('-')[1])-Number(a.split('-')[1]));
if(!ids.length) throw Error('Nessuna esportazione conclusa.');
const id=ids[0],root=path.join(dir,'.partial-'+id);
const receipt=JSON.parse(fs.readFileSync(path.join(root,'receipt.json')));
const input=fs.readFileSync(path.join(dir,'trade-republic-'+id+'.json'));
const {metadata:m,righe}=JSON.parse(input);
const at=execution.at, seen=new Set(), byType={}, forecast={}, anomalies={},examples={};
function issue(k,i){anomalies[k]=(anomalies[k]||0)+1; (examples[k]||=[]);if(examples[k].length<3)examples[k].push(i);}
if(!receipt.ok||receipt.righe!==righe.length||input.length!==receipt.jsonBytes)issue('ricevuta_incoerente',id);
if(!fs.existsSync(receipt.csvPath)||fs.statSync(receipt.csvPath).size!==receipt.csvBytes)issue('csv_assente_o_incompleto',id);
let replays=0,comparisons=0,quoteTimeMissing=0,quoteAgeAbove15m=0,spreadAssumed=0,liveReplays=0;
for(const r of righe){
 const {isin,assetType}=r; if(!isin||seen.has(isin))issue('identificatore_mancante_o_duplicato',isin); seen.add(isin);byType[assetType]=(byType[assetType]||0)+1;
 if(!Number.isFinite(r.quoteMarketTimestamp))quoteTimeMissing++;else if(r.quoteMarketTimestamp>at+60000)issue('quote_futura',isin);else if(at-r.quoteMarketTimestamp>900000)quoteAgeAbove15m++;
 for(const [label,sample] of Object.entries({selected:r.liveMargin,...(r.livePricePerformance||{})})){
  if(!sample?.available)continue;
  const a=sample.model||{},q=sample.quote||{};
  const z=pgNetDistribution({grossMedian:a.grossMean*Math.exp(-a.sigma*a.sigma/2),taxBasis:a.taxBasis,sigma:a.sigma,capital:a.capital,taxRate:a.taxRate,spread:a.spread,buyFee:a.buyFee,sellFee:a.sellFee,deductibleFees:a.deductibleFees,postTaxCost:a.postTaxCost});
  if(!z){issue('live_input_non_validi',isin);continue;} liveReplays++;
  if(!Number.isFinite(a.calculatedAt)||q.bidCurrency!=='EUR'||q.askCurrency!=='EUR'||!q.exchange||a.calculatedAt-Math.min(q.bidAt,q.askAt)>120000||Math.max(q.bidAt,q.askAt)>a.calculatedAt+60000)issue('live_fonte_o_eta',isin);
  for(const [field,expected] of [['meanNetEUR',z.meanNetEur],['meanNetPct',z.meanNet*100],['probabilityProfitPct',z.probabilityProfit*100],['p10NetPct',z.p10Net*100],['pricePerformancePct',(a.priceOnlyGrossMean*a.entryRatio-1)*100]]){
   comparisons++;if(!Number.isFinite(sample[field])||Math.abs(sample[field]-expected)>1e-7*Math.max(1,Math.abs(expected)))issue('live_ricalcolo_'+field,isin);
  }
 }
 for(const h of ['1w','1m','3m','1y','3y','5y']){
  const s=r.pg?.[h], k=assetType+'.'+h;const c=(forecast[k]||={available:0,unavailable:0});
  if(!s||s.status!=='conditional_uncalibrated'){c.unavailable++;continue;} c.available++;
  if(!s.input){issue('input_assenti',isin);continue;}
  const z=pgNetDistribution(s.input); if(!z){issue('input_non_validi',isin);continue;}replays++;
  if(!s.input.spreadObserved)spreadAssumed++;
  if(!(s.probabilityProfitPct>=0&&s.probabilityProfitPct<=100&&s.p10NetPct<=s.medianNetPct&&s.medianNetPct<=s.p90NetPct))issue('probabilita_o_quantili',isin);
  for(const [field,expected] of [['meanNetEUR',z.meanNetEur],['meanNetPct',z.meanNet*100],['probabilityProfitPct',z.probabilityProfit*100],['medianNetPct',z.medianNet*100],['p10NetPct',z.p10Net*100],['p90NetPct',z.p90Net*100]]){
   comparisons++; if(!Number.isFinite(s[field])||Math.abs(s[field]-expected)>1e-7*Math.max(1,Math.abs(expected)))issue('ricalcolo_'+field,isin);
  }
 }
}
function liveFile(name, inspect) {
 try { const data=JSON.parse(fs.readFileSync(path.join(base,name),'utf8'));return {loaded:true,observedAt:data.t??null,...inspect(data)}; }
 catch(error){return {loaded:false,error:error.message};}
}
const live = {
 selfTest:liveFile('ultima-verifica.json',data=>{
  const checks=Array.isArray(data.checks)?data.checks:[];
  return {version:data.ver||data.version||null,ageMinutes:Number.isFinite(data.t)?Math.round((at-data.t)/60000):null,
   checks:checks.length,errors:checks.filter(c=>c[1]==='err'),warnings:checks.filter(c=>c[1]==='warn'),
   scope:checks.filter(c=>/strumenti controllati|prezzi.*trade republic/i.test(c[0]))};
 }),
 etf:liveFile('dati-etf.json',data=>{
  const rows=data.righe, identities=new Set(rows.map(x=>x.r?.isin));
  const counters={rows:rows.length,distinct:identities.size,missingPrice:0,negativeSpread:0,unconfirmedYieldUnit:0,missingUnderlying:0,historyTooShortWithReported5Y:0};
  for(const x of rows){const p=x.perf||{},r=x.r||{};if(!(Number.isFinite(p.px)&&p.px>0))counters.missingPrice++;
   if(p.sp<0)counters.negativeSpread++;if(r.yield>=0.3)counters.unconfirmedYieldUnit++;
   if(!r.underlyingIndex)counters.missingUnderlying++;
   if(Number.isFinite(x.trend?.span)&&x.trend.span<1750&&Number.isFinite(p.y5))counters.historyTooShortWithReported5Y++;
  }return counters;}),
 external:liveFile('esterni.json',data=>{const market=Object.values(data.dati);return {records:market.length,sourceErrors:market.filter(x=>x.err).length,missingSourceTime:market.filter(x=>!Number.isFinite(x.t)).length,futureDated:market.filter(x=>x.t>at+60000).length};})
};
const report={live,slotAt:execution.slotAt,checkedAt:new Date(at).toISOString(),exportId:id,exportAsOf:new Date(m.snapshotFinishedAt).toISOString(),ageMinutes:Math.round((at-m.snapshotFinishedAt)/60000),sha256:crypto.createHash('sha256').update(input).digest('hex'),rows:righe.length,distinct:seen.size,byType,availableEndpointsComplete:m.completeAvailableEndpoints,globalCatalogComplete:m.completeGlobalBrokerCatalog,sourceErrors:m.errors,cryptoCoverage:byType.crypto||0,replays,liveReplays,comparisons,anomalies,examples,forecast,quoteTimeMissing,quoteAgeAbove15m,spreadAssumedForecasts:spreadAssumed,predictiveValidation:'non dimostrata',scope:'Controllo dello snapshot esportato. Età di quotazione cronologica da interpretare rispetto alla sessione e alla fonte. Nessuna verifica esterna in questo script.'};
const logs=path.join(base,'verifiche-codex');fs.mkdirSync(logs,{recursive:true});fs.writeFileSync(path.join(logs,'verifica-'+at+'.json'),JSON.stringify(report,null,2),{flag:'wx'});recordDatasetComparison(base,report);console.log(JSON.stringify(report));

// Public official-source context only. Optional child never delays or changes the core verifier.
try {
 const contextModule=path.join(base,'contesto-mercati.cjs');
 if(fs.existsSync(contextModule)){
  const child=require('node:child_process').spawn(process.execPath,[contextModule,'--out',path.join(base,'verifiche-codex','contesto-mercati')],{cwd:base,detached:true,stdio:'ignore',windowsHide:true});
  child.on('error',()=>{});child.unref();
 }
} catch { /* Context fetch unavailability does not block arithmetic/data verification. */ }
