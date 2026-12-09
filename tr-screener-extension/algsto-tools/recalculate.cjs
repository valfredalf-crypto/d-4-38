'use strict';
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const engine = require('./algsto-model.cjs');
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const engineDigest = digest(fs.readFileSync(require.resolve('./algsto-model.cjs')));
const root=path.join(process.env.ALGSTO_RUN,'algsto-data'), input=path.join(root,'input'), out=path.join(root,'calculated');
fs.mkdirSync(out,{recursive:true});
const asOf=Date.parse(process.env.ALGSTO_ASOF);
const origins=JSON.parse(process.env.ALGSTO_ORIGINS), anchor=origins[0];
const capital=5000, spreadBps=20, days=86400000;
const rounded = v => Math.round(v*1e6)/1e6;
const day = t => new Date(t).toISOString().slice(0,10);
function endIndex(times, end) {
  let lo=0, hi=times.length;
  while(lo<hi) {let mid=(lo+hi)>>1;if(times[mid]<=end) lo=mid+1; else hi=mid;}
  return lo-1;
}
function replay(hist,key,origin,kind) {
  const cutoff=Date.parse(origin+'T23:59:59Z');
  const fit=engine.fit(hist,key,{asOf:cutoff,assetType:kind});
  const base={originDate:origin,status:'unavailable'};
  if(fit.status!=='available') return {...base,code:fit.code};
  const opts={asOf:cutoff,capital,assetType:kind,mode:'backtest',spreadBps};
  const pred=engine.price(fit,opts), flat=engine.baseline(fit,opts);
  if(pred.status!=='available'||flat.status!=='available')return {...base,code:pred.code||flat.code};
  const i=endIndex(hist.times,cutoff), j=engine.terminalIndex(hist,i,key);
  const detail={...base,observationDate:day(hist.times[i]),predictedNetPct:rounded(pred.meanNetPct),
    probabilityProfitPct:rounded(pred.probabilityProfitPct),p10NetPct:rounded(pred.p10NetPct),
    baselineNetPct:rounded(flat.meanNetPct),incomeBasis:fit.incomeBasis};
  if(j<0 || j>=hist.times.length || hist.times[j]>asOf) {
    const targetDay=hist.times[i]+({ '1w':7, '3m':91, '6m':183, '1y':365 }[key])*days;
    const pending=targetDay+3*days>Math.min(hist.times.at(-1),asOf);
    return {...detail,status:pending?'immature':'uncertain',code:pending?'terminal_close_pending':'no_comparable_terminal_bar'};
  }
  const endDate=day(hist.times[j]), wanted={ '1w':7, '3m':91, '6m':183, '1y':365 }[key];
  if(hist.times[j]-hist.times[i]>(wanted*1.25+7)*days||hist.bad[j]!==hist.bad[i]) {
    return {...detail,endDate,status:'uncertain',code:'gap_or_corporate_action'};
  }
  let dividends=0;
  if(fit.dividendCoverage==='observed') {
    for(const ev of hist.dividends) if(ev.t>hist.times[i]&&ev.t<=hist.times[j]) dividends+=ev.amount;
  }
  const real=engine.realized(fit,opts,hist.reference[j]*hist.factors[j]/hist.factors[i],dividends);
  if(real.status!=='available') return {...detail,code:real.code};
  return {...detail,endDate,status:'matured',observedNetPct:rounded(real.netPct),errorPp:rounded(pred.meanNetPct-real.netPct)};
}
const part=Number(process.argv[2]||0),parts=Number(process.argv[3]||1);
let count=0,skipped=0,errors=0;
const fingerprint=[engineDigest,asOf,origins.join(','),'adapters-v5',digest(fs.readFileSync(__filename))].join(':');
for(const filename of fs.readdirSync(input).filter(n=>n.endsWith('.json.gz'))) {
  const id=filename.slice(0,12);
  if(parseInt(digest(id).slice(0,6),16)%parts!==part) continue;
  const cachedPath=path.join(out,id+'.json');
  try{
    const bytes=fs.readFileSync(path.join(input,filename)), srcHash=digest(bytes);
    if(fs.existsSync(cachedPath)){
      const previous=JSON.parse(fs.readFileSync(cachedPath));
      if(previous.fingerprint===fingerprint&&previous.inputHash===srcHash){skipped++;continue;}
    }
    const source=JSON.parse(zlib.gunzipSync(bytes));const isFundSource=source.source.startsWith('justETF');
    const basis=isFundSource?'provider_price_observed':source.priceBasis;
    const hist=engine.prepare({...source,priceBasis:basis,historySource:source.source,exchange:isFundSource?null:source.exchange,
      cashEventsVerified:source.dividendCoverage==='observed',accumulationVerified:source.dividendCoverage==='accumulating'});
    const fits={}, replayAnchor={}, folds={};
    for(const horizon of engine.horizons){
      const fit=engine.fit(hist,horizon,{asOf,assetType:source.kind});
      fits[horizon]=fit.status==='available'?fit:{status:'unavailable',code:fit.code,reason:fit.reason};
      replayAnchor[horizon]=replay(hist,horizon,anchor,source.kind);
      folds[horizon]=origins.slice(1).map(date=>replay(hist,horizon,date,source.kind));
    }
    const entry={kind:source.kind,name:source.name,historySource:source.source,priceBasis:basis,exchange:isFundSource?null:source.exchange,
      identityEvidence:source.identityEvidence,currency:'EUR',historyDigest:source.historyDigest,fits,replay:replayAnchor};
    const temp=cachedPath+'.new';
    fs.writeFileSync(temp,JSON.stringify({inputHash:srcHash,fingerprint,entry,folds}));
    fs.renameSync(temp,cachedPath);count++;
  }catch(err){
    if(++errors<5)console.error(filename,err.message);
  }
}
console.log(JSON.stringify({part,parts,changed:count,skipped,errors,modelId:engine.modelId}));
if(errors)process.exitCode=1;
