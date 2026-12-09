import test from 'node:test';
import assert from 'node:assert/strict';
import {rankedSourceGroups,latestObservations} from '../autorun/rank-observations.mjs';
import {includeScreenRankings} from '../autorun/mobile/segnali/screen-rankings.mjs';
const now=1800000000000, memberAt=now-3600000;
const names={etf:'ETF selezione 2',stock:'Azioni selezione 2'};
const id=(type,i)=>(type==='etf'?'IE':'US')+String(i).padStart(10,'0');
function example(type, i, days=7) {
 return {isin:id(type,i),assetType:type,sourceScreen:names[type],horizonDays:days,membershipAsOf:memberAt,
   validation:'scenario_only',incomeBasis:'price_only',venueVerified:true,exchange:'TIB',currency:'EUR',quoteAt:now-5000,
   capitalEUR:5000,bid:10,ask:10.1,p10EUR:-300-i,netEUR:i-15,probability:.42,eligibleForPurchase:false};
}
function report() {
 const report={schema:1,rankSchema:2,asOf:now,examined:18,examinedByType:{stock:9,etf:9},rows:[],rankingRows:[],sourceGroups:[],screenCoverage:[]};
 for (const type of ['stock','etf']) {
  const group=new Map();
  for(let i=1;i<=9;i++) {
   group.set(id(type,i),{name:'item '+i,forecasts:Object.fromEntries(['1w','3m','1y'].map(key=>[key,{comparable:true,netEUR:i,p10EUR:-100,p90EUR:200,probability:.6,forecastAt:now-10000000}]))});
   for(const days of [7,91,365])report.rankingRows.push(example(type,i,days));
  }
  report.sourceGroups.push(...rankedSourceGroups(group,type,names[type],memberAt,now));
  report.screenCoverage.push({name:names[type],received:9,expected:11,selectedLive:9,membershipAsOf:memberAt});
 }
 return report;
}
const project=(r,at=now)=>{const s={rankings:[],coverage:{rankGroups:[]}};includeScreenRankings(s,r,at);return s;};
test('two distinct top fives over three horizons include real negatives without qualifying them as buys',()=>{
 const s=project(report());assert.equal(s.rankings.length,30);
 for(const g of s.coverage.rankGroups){
  assert.equal(g.included,5);assert.equal(g.population,9);
  const rows=s.rankings.filter(v=>v.assetType===g.assetType&&v.horizonDays===g.horizonDays);
  assert.deepEqual(rows.map(v=>v.netMeanEUR),[-6,-7,-8,-9,-10]);
  assert.ok(rows.every(v=>v.eligibleForPurchase===false&&v.quoteStatus==='fresh'));
 }
});
test('all eligible source members participate in dated rankings without mixing models or asserting a live quote',()=>{
 const r=report();r.rankingRows=r.rankingRows.filter(row=>row.isin.endsWith('1'));
 const s=project(r);assert.equal(s.rankings.length,30);
 assert.ok(s.rankings.every(v=>v.forecastSource==='screener_pg'&&v.quoteAt===null&&v.quoteStatus==='last_estimate'&&v.eligibleForPurchase===false));
 assert.ok(s.coverage.rankGroups.every(v=>v.referenceCount===9&&v.liveCount===1&&v.population===9));
 const at=now+86400001;assert.equal(project(r,at).rankings.length,0);
});
test('dated executable scenarios retain timestamp and may never be described as current purchases',()=>{
 const r=report();r.sourceGroups=[];r.rankingRows=r.rankingRows.map(x=>({...x,quoteAt:now-121000,eligibleForPurchase:true}));
 const s=project(r);assert.equal(s.rankings.length,30);assert.ok(s.rankings.every(v=>!v.eligibleForPurchase&&v.quoteAt===now-121000&&v.quoteStatus==='last_estimate'));
 const members=new Map([['stock|'+id('stock',1),memberAt]]), x=r.rankingRows.find(v=>v.assetType==='stock');
 const stored=latestObservations({schema:1,rows:[x]},[x,{...x,isin:id('stock',2)}],members,now);
 assert.equal(stored.length,1);assert.deepEqual(stored[0],x);
});
test('the portfolio selection excludes verified ETCs even when the broker labels them as funds',async()=>{
 const {selectCandidates}=await import('../autorun/balanced-candidates.mjs');
 const {readFile}=await import('node:fs/promises');
 const canonical=await readFile(new URL('../algsto-tools/confirmed-non-funds.json',import.meta.url),'utf8');
 assert.equal(await readFile(new URL('../autorun/confirmed-non-funds.json',import.meta.url),'utf8'),canonical);
 const rows=['IE00B43VDT70','IE00B94QLR02','IE00B3XXRP09'].map(isin=>({isin,name:isin,quoteRouteVerified:true,quoteVenue:'TIB',quoteAt:now-5000}));
 const s=selectCandidates({screens:[{kind:'etf',id:'named-funds',name:'ETF selezione 2',verified:true,membershipAsOf:memberAt,rows}]},now);
 assert.deepEqual(s.picks.map(x=>x.isin),['IE00B3XXRP09']);assert.equal(s.scopeCounts.etf2,1);
});
