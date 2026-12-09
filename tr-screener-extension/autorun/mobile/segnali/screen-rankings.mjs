import fs from 'node:fs/promises';
import path from 'node:path';
export const byExpectedNet = (a, b) => b.netEUR - a.netEUR || b.p10EUR - a.p10EUR || a.isin.localeCompare(b.isin);

const labels={stock:'Azioni selezione 2',etf:'ETF selezione 2'};
const horizons=[7,91,365];
const recent=(t,now,max)=>Number.isSafeInteger(t)&&t>0&&t<=now&&now-t<=max;
const integer=n=>Number.isSafeInteger(n)&&n>=0?n:null;
const money=n=>Number.isFinite(n)?Math.round(n*100)/100:null;
const matches=(value,label)=>typeof value==='string'&&value.trim().toLowerCase()===label.toLowerCase();
export async function readScreenReport(pushRoot){
  try{return JSON.parse(await fs.readFile(path.join(pushRoot,'data','cache','balanced-candidates','screen-live.json'),'utf8'));}
  catch(e){if(e.code==='ENOENT'||e instanceof SyntaxError)return null;throw e;}
}
function validEstimate(r, evidence, now) {
  return /^[A-Z]{2}[A-Z0-9]{9}\d$/.test(r.isin) && r.capitalEUR===5000 &&
    r.membershipAsOf===evidence.membershipAsOf && Number.isFinite(r.netEUR) && r.netEUR>=-5000 &&
    Number.isFinite(r.p10EUR) && r.p10EUR>=-5000 && Number.isFinite(r.probability) && r.probability>=0 && r.probability<=1;
}

function latestGroup(report,evidence,assetType,sourceScreen,horizonDays,now) {
  const belongs=r=>r.assetType===assetType && r.horizonDays===horizonDays && matches(r.sourceScreen,sourceScreen) && validEstimate(r,evidence,now);
  const raw = (report.rankingRows || []).filter(r=>belongs(r) && r.venueVerified===true && r.currency==='EUR' &&
    r.exchange==='TIB' && r.validation==='scenario_only' && r.incomeBasis==='price_only' && r.bid>0 && r.ask>=r.bid &&
    recent(r.quoteAt,now,86400000) && r.quoteAt<=report.asOf);
  const observations=new Map();
  for (const r of raw) if ((observations.get(r.isin)?.quoteAt ?? 0) < r.quoteAt) observations.set(r.isin,r);
  const dated=[...observations.values()].sort(byExpectedNet);
  const live=dated.filter(r=>recent(r.quoteAt,now,120000));
  const ref=(report.sourceGroups||[]).find(g=>g.assetType===assetType && g.horizonDays===horizonDays &&
    matches(g.sourceScreen,sourceScreen) && g.membershipAsOf===evidence.membershipAsOf);
  const saved=(ref?.leaders||[]).filter(r=>belongs(r)&&r.forecastSource==='screener_pg'&&recent(r.sampledAt,now,86400000)).sort(byExpectedNet);
  // Compare like with like. A dated broad ranking is its own table, never an
  // invented continuation of a current list computed with a different model.
  let pool=live, forecastSource='algsto_tib', population=live.length;
  if (live.length<5) {
    if (saved.length>live.length && saved.length>=Math.min(5,dated.length)) {
      pool=saved; forecastSource='screener_pg'; population=ref.population;
    } else if (dated.length>live.length) {pool=dated;population=dated.length;}
  }
  const selected=pool.slice(0,5).map((r,index)=>{
    const fresh=forecastSource==='algsto_tib' && recent(r.quoteAt,now,120000);
    return {id:r.isin,name:String(r.name||r.isin).slice(0,64),assetType,horizonDays,sourceScreen,rank:index+1,
      capitalEUR:5000,netMeanEUR:money(r.netEUR),netP10EUR:money(r.p10EUR),netP90EUR:money(r.p90EUR),
      probabilityGain:Math.round(r.probability*10000)/10000,askEUR:forecastSource==='algsto_tib'?r.ask:null,
      quoteAt:forecastSource==='algsto_tib'?r.quoteAt:null,sampledAt:r.sampledAt??r.quoteAt,
      priceGrowthPct:money(r.priceGrowthPct),status:'scenario_only',forecastSource,
      quoteStatus:fresh?'fresh':'last_estimate',eligibleForPurchase:fresh && r.eligibleForPurchase===true};
  });
  const status=selected.length ? selected.every(r=>r.quoteStatus==='fresh')?'ranked':'last_estimate' : 'no_eligible';
  return {selected,coverage:{assetType,horizonDays,eligible:population,population,included:selected.length,
    liveCount:live.length,observedCount:dated.length,referenceCount:saved.length?(ref?.population??0):0,forecastSource,status}};
}

export function includeScreenRankings(snapshot,report,now){
  if(report?.schema!==1||!Array.isArray(report.screenCoverage)||!Array.isArray(report.rows))return;
  const current=recent(report.asOf,now,120000);
  const captured=Object.entries(labels).map(([assetType,sourceScreen])=>({assetType,sourceScreen,evidence:report.screenCoverage.find(s=>matches(s.name,sourceScreen))}));
  const total=captured.reduce((sum,v)=>sum+(integer(v.evidence?.selectedLive)??0),0);
  const coverage=snapshot.coverage;
  coverage.screenerAsOf=report.asOf;coverage.screenerExamined=integer(report.examined);
  coverage.screeners=[];
  // Older source inputs may also include independently calculated crypto or other horizons.
  snapshot.rankings=snapshot.rankings.filter(r=>!labels[r.assetType]||!horizons.includes(r.horizonDays));
  coverage.rankGroups=coverage.rankGroups.filter(g=>!labels[g.assetType]||!horizons.includes(g.horizonDays));
  for(const {assetType,sourceScreen,evidence} of captured){
    const memberProof=recent(evidence?.membershipAsOf,now,86400000);
    const selected=integer(evidence?.selectedLive);
    const examined=integer(report.examinedByType?.[assetType]) ?? (total===report.examined?selected:null);
    coverage.screeners.push({assetType,sourceScreen,members:integer(evidence?.received),expected:integer(evidence?.expected),selected,examined,membershipAsOf:memberProof?evidence.membershipAsOf:null});
    for(const horizonDays of horizons){
      if (report.rankSchema===2 && memberProof) {
        const group=latestGroup(report,evidence,assetType,sourceScreen,horizonDays,now);
        snapshot.rankings.push(...group.selected);coverage.rankGroups.push(group.coverage);continue;
      }
      const matching=report.rows.filter(r=>r.assetType===assetType&&r.horizonDays===horizonDays&&matches(r.sourceScreen,sourceScreen));
      const rows=new Map();
      if(current&&memberProof)for(const r of matching){
        if(!/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(r.isin)||r.capitalEUR!==5000||r.validation!=='scenario_only'||r.incomeBasis!=='price_only'||
            r.venueVerified!==true||r.exchange!=='TIB'||r.currency!=='EUR'||r.membershipAsOf!==evidence.membershipAsOf||!recent(r.quoteAt,now,120000)||r.quoteAt>report.asOf||
            !(Number.isFinite(r.bid)&&Number.isFinite(r.ask)&&r.bid>0&&r.ask>=r.bid)||!Number.isFinite(r.netEUR)||!Number.isFinite(r.p10EUR)||
            !Number.isFinite(r.probability)||r.probability<0||r.probability>1)continue;
        if(!rows.has(r.isin)||rows.get(r.isin).quoteAt<r.quoteAt)rows.set(r.isin,r);
      }
      const best=[...rows.values()].sort((a,b)=>b.netEUR-a.netEUR||b.p10EUR-a.p10EUR||a.isin.localeCompare(b.isin)).slice(0,5);
      coverage.rankGroups.push({assetType,horizonDays,eligible:rows.size,included:best.length,status:!memberProof?'unverified_screen':!current?'stale_book':best.length?'ranked':matching.length?'no_current_book':'no_eligible'});
      for(const [index,r] of best.entries())snapshot.rankings.push({id:r.isin,name:String(r.name||r.isin).slice(0,64),assetType,horizonDays,sourceScreen,rank:index+1,capitalEUR:5000,
        netMeanEUR:money(r.netEUR),netP10EUR:money(r.p10EUR),netP90EUR:money(r.p90EUR),probabilityGain:Math.round(r.probability*10000)/10000,
        askEUR:r.ask,quoteAt:r.quoteAt,priceGrowthPct:money(r.priceGrowthPct),status:'scenario_only'});
    }
  }
  coverage.rankingsBeforePayloadLimit=snapshot.rankings.length;coverage.rankingsIncluded=snapshot.rankings.length;
}
