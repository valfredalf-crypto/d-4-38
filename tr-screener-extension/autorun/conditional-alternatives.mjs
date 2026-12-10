// Model references are kept separate from purchase proposals. A €5,000
// estimate cannot be scaled to the proceeds of a particular sale.
const finite=Number.isFinite;
const isId=x=>typeof x==='string'&&/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(x);
const recent=(t,at,limit)=>Number.isSafeInteger(t)&&t<=at+1000&&at-t<=limit;

function paired(row,fromId,sourceAt,asOf,screenIds){
 return row?.fromId===fromId&&isId(row.toId)&&row.toId!==fromId&&
  [7,91,365].includes(row.horizonDays)&&row.portfolioAt===sourceAt&&
  recent(row.quoteAt,asOf,120000)&&screenIds?.get(row.toId)?.includes(row.sourceScreen)&&
  row.executable===false&&['keep','conditional_review'].includes(row.decision)&&
  [row.amountEUR,row.buyValueEUR,row.feesNowEUR,row.holdNetEUR,row.switchNetEUR,row.incrementalEUR].every(finite)&&
  row.amountEUR>0&&row.buyValueEUR>0&&row.buyValueEUR<=row.amountEUR+.02&&
  Math.abs(row.switchNetEUR-row.holdNetEUR-row.incrementalEUR)<=.031&&
  Number.isSafeInteger(row.sellQty)&&row.sellQty>0&&Number.isSafeInteger(row.buyQty)&&row.buyQty>0&&
  Array.isArray(row.targetPerformance);
}

/** Each holding gets its own strictly dated model comparison or a clearly
 * labeled standard-capital reference when the sale cannot be modeled. */
export function conditionalAlternatives({snapshot,source,referenceTopFive,asOf,screenIds=new Map()}={}){
 const sourceAt=source?.source?.collectedAt;
 const positions=Array.isArray(source?.positions)&&recent(sourceAt,asOf,900000)?source.positions:[];
 const references=[...(referenceTopFive?.rows?.etf||[]),...(referenceTopFive?.rows?.stock||[])]
  .filter(r=>isId(r.isin)&&recent(r.quoteAt,asOf,120000)&&r.purchaseEligible===false&&
   r.capitalEUR===5000&&r.horizonDays===365&&r.exchange==='TIB'&&r.currency==='EUR'&&
   finite(r.netMeanEUR)&&finite(r.netP10EUR)&&finite(r.probabilityGain)&&
   finite(r.askEUR)&&r.askEUR>0&&finite(r.bidEUR)&&r.bidEUR<=r.askEUR)
  .sort((a,b)=>b.netMeanEUR-a.netMeanEUR||b.netP10EUR-a.netP10EUR||a.isin.localeCompare(b.isin));
 return positions.map(position=>{
  const found=[];const seen=new Set([position.id]);
  const groups=snapshot?.source?.collectedAt===sourceAt?snapshot?.reallocation?.byPosition?.find(p=>p.fromId===position.id)?.horizons:[];
  const exact=(groups||[]).flatMap(g=>g?.scenarios||[])
   .filter(row=>paired(row,position.id,sourceAt,asOf,screenIds))
   .sort((a,b)=>Number(b.horizonDays===365)-Number(a.horizonDays===365)||b.incrementalEUR-a.incrementalEUR||a.toId.localeCompare(b.toId));
  for(const row of exact){
   if(seen.has(row.toId))continue;seen.add(row.toId);
   found.push({kind:'paired_sale_model',toId:row.toId,toName:row.toName,quoteAt:row.quoteAt,
    sourceScreen:row.sourceScreen,purchaseEligible:false,stableGrowthVerified:false,comparison:row});
   if(found.length===3)break;
  }
  for(const row of references){
   if(found.length===3)break;
   if(seen.has(row.isin))continue;seen.add(row.isin);
   found.push({kind:'standard_capital_reference',toId:row.isin,toName:row.name,quoteAt:row.quoteAt,
    sourceScreen:row.assetType==='stock'?'Azioni selezione 2':'ETF selezione 2',
    purchaseEligible:false,stableGrowthVerified:false,capitalEUR:5000,horizonDays:365,
    netMeanEUR:row.netMeanEUR,netP10EUR:row.netP10EUR,probabilityGain:row.probabilityGain,
    bidEUR:row.bidEUR,askEUR:row.askEUR,exchange:'TIB',currency:'EUR'});
  }
  return {fromId:position.id,fromName:position.name||position.id,marketValueEUR:position.marketValueEUR,
   taxBasisKnown:position.costBasisKnown===true,quantityKnown:finite(position.quantity)&&position.quantity>0,
   sourceAt,asOf,alternatives:found};
 });
}
