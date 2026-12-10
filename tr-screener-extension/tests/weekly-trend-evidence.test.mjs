import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {weeklyEvidenceFromNative,evaluateWeeklyTrend,WEEKLY_TREND_VERSION,saveWeeklyCaptures} from '../autorun/weekly-trend-evidence.mjs';
import {loadStableGrowthContext,stableDecision} from '../autorun/stable-growth-filter.mjs';

const ISIN='IE00BK5BQT80',HOUR=3600000,AS_OF=Date.UTC(2026,11,10,20,30);
function native({dip=0,days=[4,7,8,9,10]}={}){
 const aggregates=[];let i=0;
 for(const day of days)for(let h=8;h<20;h++){
  const time=Date.UTC(2026,11,day,h),close=(100+i*.04)*(day===9&&h===13?1-dip:1);
  aggregates.push({time,open:close-.01,high:close+.02,low:close-.02,close});i++;
 }
 const chart={resolution:HOUR,lastAggregateEndTime:aggregates.at(-1).time+HOUR,aggregates};
 return {isin:ISIN,requestId:ISIN+'.TIB',routeVerified:true,identity:{isin:ISIN,listings:[{slug:'TIB',currencyId:'EUR',active:true}]},
  chart,receivedAt:AS_OF-10000,quoteAt:AS_OF-30000};
}
const evaluate=(e,bookAt=AS_OF-30000)=>evaluateWeeklyTrend(e,{isin:ISIN,asOf:AS_OF,bookAt});

test('multi-session Trade Republic five-day curve passes with small observed fluctuations',()=>{
 const evidence=weeklyEvidenceFromNative(native()),result=evaluate(evidence);
 assert.equal(result.eligible,true);assert.equal(result.version,WEEKLY_TREND_VERSION);
 assert.equal(result.metrics.substantialDates,5);assert.equal(result.metrics.observations,60);
 assert.ok(result.metrics.returnPct>0);assert.ok(result.receipt.barsSha256);
});

test('positive endpoints do not hide an unstable weekly drawdown',()=>{
 const result=evaluate(weeklyEvidenceFromNative(native({dip:.06})));
 assert.equal(result.eligible,false);assert.equal(result.reason,'weekly_trend_not_stable');
 assert.ok(result.metrics.maxDrawdownPct>3);
});

test('too few trading dates, stale book, altered data and wrong listing fail closed',()=>{
 const short=evaluate(weeklyEvidenceFromNative(native({days:[8,9,10]})));
 assert.equal(short.eligible,false);
 const evidence=weeklyEvidenceFromNative(native());
 assert.equal(evaluate(evidence,AS_OF-180000).reason,'stale_book');
 evidence.bars[10].close+=1;
 assert.equal(evaluate(evidence).reason,'short_or_altered_weekly_path');
 const wrong=native();wrong.identity.listings[0].currencyId='USD';
 assert.throws(()=>weeklyEvidenceFromNative(wrong),/identity_or_route/);
});

test('unfinished and synthetic chart bars never become observed weekly growth',()=>{
 const n=native();n.chart.aggregates.push({time:n.chart.lastAggregateEndTime,open:999,high:999,low:999,close:999});
 const result=evaluate(weeklyEvidenceFromNative(n));assert.equal(result.eligible,true);
 n.chart.aggregates[5].isSynthetic=true;
 assert.throws(()=>weeklyEvidenceFromNative(n),/synthetic/);
});

test('the verified five-day observation is persisted and used by the report filter',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'tr-weekly-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const file=path.join(root,'mobile','private','stable-weekly-trend.json');
 const saved=await saveWeeklyCaptures(file,[native()],AS_OF);
 assert.equal(saved.stored,1);assert.equal(saved.rejected,0);
 const context=await loadStableGrowthContext(root,AS_OF);
 const result=stableDecision(context,ISIN,'TIB');
 assert.equal(result.eligible,true);assert.equal(result.metrics.substantialDates,5);
});
