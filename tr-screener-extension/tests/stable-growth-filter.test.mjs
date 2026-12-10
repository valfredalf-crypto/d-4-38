import {test} from 'node:test';
import assert from 'node:assert/strict';
import {evaluateStableGrowth,DEFAULT_STABLE_POLICY,emptyStableContext,
 filterStableSnapshot,filterStableReview} from '../autorun/stable-growth-filter.mjs';

const MINUTE=60_000, STEP=5*MINUTE, HOUR=60*MINUTE;
const ISIN='IE00BK5BQT80', OTHER='LU1829219390';
const AS_OF=Date.UTC(2026,11,10,12,1);
const END=AS_OF-MINUTE;

// Synthetic continuous session keeps calendar handling independent of an actual
// exchange holiday. No fixture represents a real market observation.
function evidenceFor(prices){
 const closes=prices??Array.from({length:313},(_,index)=>100*Math.pow(1.00005,index));
 const first=END-(closes.length-1)*STEP;
 const bars=closes.slice(1).map((close,index)=>({
  startAt:first+index*STEP,endAt:first+(index+1)*STEP,
  open:closes[index],high:Math.max(closes[index],close)*1.00005,
  low:Math.min(closes[index],close)*.99995,close
 }));
 return {schema:'tr-stable-intraday-v1',isin:ISIN,exchange:'TIB',currency:'EUR',
  source:'trade_republic',priceBasis:'trade_ohlc',cadenceMs:STEP,collectedAt:AS_OF-500,
  calendar:{source:'exchange_calendar',exchange:'TIB',fromAt:first-STEP,toAt:AS_OF+HOUR,
   sessions:[{openAt:first-STEP,closeAt:AS_OF+HOUR}]},bars};
}
function evaluate(evidence,overrides={}){
 return evaluateStableGrowth(evidence,{isin:ISIN,exchange:'TIB',currency:'EUR',asOf:AS_OF,...overrides});
}
function notEligible(evidence,overrides={}){
 const result=evaluate(evidence,overrides);
 assert.equal(result.eligible,false);
 assert.equal(typeof result.reason,'string');
 assert.ok(result.reason.length>0);
 return result;
}

test('a complete steadily rising intraday path can pass both windows',()=>{
 const result=evaluate(evidenceFor());
 assert.equal(result.eligible,true);
 assert.ok(result.receipt,'reproducible calculation receipt is returned');
 assert.ok(result.policy,'operational thresholds are disclosed');
 assert.ok(result.windows,'window observations are disclosed');
});

test('a rising twelve-hour series cannot stand in for the missing twenty-four hours',()=>{
 const evidence=evidenceFor();
 evidence.bars=evidence.bars.filter(bar=>bar.startAt>=END-12*HOUR);
 notEligible(evidence);
});

test('two rising endpoints are not evidence of a stable path between them',()=>{
 const evidence=evidenceFor();
 evidence.bars=[evidence.bars[0],evidence.bars.at(-1)];
 evidence.eligible=true;
 evidence.return12hPct=2;
 evidence.return24hPct=3;
 evidence.maxDrawdownPct=0;
 notEligible(evidence);
});

test('a positive full-day return does not override a negative twelve-hour return',()=>{
 const prices=Array.from({length:313},(_,index)=>{
  if(index<=168)return 100+index/168;
  if(index<=300)return 101-.2*(index-168)/132;
  return 100.8+.01*(index-300)/12;
 });
 assert.ok(prices.at(-1)>prices[24]);
 assert.ok(prices.at(-1)<prices[168]);
 notEligible(evidenceFor(prices));
});

test('a positive twelve-hour recovery does not override a negative full-day return',()=>{
 const prices=Array.from({length:313},(_,index)=>index<=24?100+index*.001:
  index<=168?100.024-.124*(index-24)/144:99.9+.09*(index-168)/144);
 assert.ok(prices.at(-1)>prices[168]);
 assert.ok(prices.at(-1)<prices[24]);
 notEligible(evidenceFor(prices));
});

test('a large fall and subsequent recovery is excluded even with positive endpoints',()=>{
 const prices=Array.from({length:313},(_,index)=>100+index*.005);
 for(let index=240;index<252;index++)prices[index]*=.98;
 const evidence=evidenceFor(prices);
 evidence.eligible=true;
 evidence.windows={12:{eligible:true},24:{eligible:true}};
 notEligible(evidence);
});

test('a cumulative drawdown fails even when every individual fall is small',()=>{
 const prices=Array.from({length:313},(_,index)=>100+index*.005);
 for(let index=230;index<=245;index++)prices[index]*=1-.001*(index-229);
 notEligible(evidenceFor(prices));
});

test('one five-minute fall above half a percent fails below the one-percent drawdown cap',()=>{
 const prices=Array.from({length:313},(_,index)=>100+index*.005);
 prices[240]*=.994;
 notEligible(evidenceFor(prices));
});

test('three distinct moderate drawdown episodes fail even without a large single fall',()=>{
 const prices=Array.from({length:313},(_,index)=>100+index*.005);
 for(const index of [200,240,280])prices[index]*=.9965;
 notEligible(evidenceFor(prices));
});

test('two recovered moderate drawdowns are within the declared episode allowance',()=>{
 const prices=Array.from({length:313},(_,index)=>100+index*.005);
 for(const index of [200,240])prices[index]*=.9965;
 assert.equal(evaluate(evidenceFor(prices)).eligible,true);
});

test('intrabar low reveals a significant decline hidden by rising closes',()=>{
 const evidence=evidenceFor();
 const bar=evidence.bars.at(-8);
 bar.low=bar.open*.99;
 notEligible(evidence);
});

test('a final-hour decline is excluded even when twelve and twenty-four hours rise',()=>{
 const prices=Array.from({length:313},(_,index)=>100+index*.005);
 for(let index=301;index<prices.length;index++)prices[index]=prices[300]-.005*(index-300);
 assert.ok(prices.at(-1)>prices[168]);
 assert.ok(prices.at(-1)>prices[24]);
 notEligible(evidenceFor(prices));
});

test('closed sessions are not forward-filled into apparent current stability',()=>{
 const evidence=evidenceFor();
 evidence.calendar.sessions[0].closeAt=END;
 notEligible(evidence);
});

test('old final bars cannot be made current by a fresh collection timestamp',()=>{
 const evidence=evidenceFor();
 evidence.bars=evidence.bars.slice(0,-4);
 evidence.collectedAt=AS_OF;
 notEligible(evidence);
});

test('the last completed bar must be at most two minutes old',()=>{
 const evidence=evidenceFor();
 notEligible(evidence,{asOf:END+3*MINUTE});
});

test('an intraday gap over fifteen open minutes fails despite high overall coverage',()=>{
 const evidence=evidenceFor();
 evidence.bars.splice(240,5);
 assert.ok(evidence.bars.length/312>.9);
 notEligible(evidence);
});

test('sparse samples fail the required session coverage',()=>{
 const evidence=evidenceFor();
 evidence.bars=evidence.bars.filter((_,index)=>index%5!==0);
 notEligible(evidence);
});

test('identity, venue, currency and schema must match the candidate',()=>{
 for(const change of [{isin:OTHER},{exchange:'XETR'},{currency:'USD'},
  {schema:'unverified-intraday-v1'},{priceBasis:'yearly_adjusted_close'}]){
  notEligible({...evidenceFor(),...change});
 }
});

test('trusted-looking pass flags without a raw path are never accepted',()=>{
 notEligible({schema:'tr-stable-intraday-v1',isin:ISIN,exchange:'TIB',currency:'EUR',
  eligible:true,verified:true,status:'passed',windows:{12:{returnPct:2},24:{returnPct:3}}});
 notEligible(null);
});

test('invalid OHLC and future observations fail instead of being silently repaired',()=>{
 const invalid=evidenceFor();
 invalid.bars[250].low=invalid.bars[250].high+1;
 notEligible(invalid);
 const future=evidenceFor();
 future.bars.at(-1).endAt=AS_OF+STEP;
 notEligible(future);
});

test('a caller cannot replace the calculation with fabricated eligibility summaries',()=>{
 const evidence=evidenceFor();
 evidence.bars=evidence.bars.slice(-10);
 evidence.eligible=true;
 evidence.verified=true;
 evidence.coveragePct=100;
 evidence.policy={minCoveragePct:0};
 evidence.windows={12:{returnPct:2,maxDrawdownPct:0},24:{returnPct:3,maxDrawdownPct:0}};
 notEligible(evidence);
});

test('a high-to-low move above half a percent is detected despite a rising close',()=>{
 const evidence=evidenceFor(),bar=evidence.bars.at(-20);
 bar.high=bar.open*1.004;
 bar.low=bar.open*.998;
 assert.ok(bar.close>bar.open);
 notEligible(evidence);
});

test('three recovered intrabar lows are separate drawdown episodes',()=>{
 const evidence=evidenceFor();
 for(const index of [200,240,280]){
  const bar=evidence.bars[index];
  bar.low=bar.open*.9965;
  assert.ok(bar.close>bar.open);
 }
 notEligible(evidence);
});

test('the ten-minute policy also accepts complete ten-minute rising OHLC bars',()=>{
 assert.equal(DEFAULT_STABLE_POLICY.cadenceMs,10*MINUTE);
 const cadenceMs=10*MINUTE;
 const closes=Array.from({length:157},(_,index)=>100*Math.pow(1.0001,index));
 const first=END-(closes.length-1)*cadenceMs;
 const evidence={...evidenceFor(),cadenceMs,
  calendar:{source:'exchange_calendar',exchange:'TIB',fromAt:first-cadenceMs,toAt:AS_OF+HOUR,
   sessions:[{openAt:first-cadenceMs,closeAt:AS_OF+HOUR}]},
  bars:closes.slice(1).map((close,index)=>({startAt:first+index*cadenceMs,endAt:first+(index+1)*cadenceMs,
   open:closes[index],high:close*1.00005,low:closes[index]*.99995,close}))};
 assert.equal(evaluate(evidence).eligible,true);
 assert.equal(evaluate(evidenceFor()).eligible,true,'finer five-minute bars remain acceptable');
});

test('the snapshot filter removes unproven targets without mutating holdings or the original archive',()=>{
 const proposal={fromId:OTHER,toId:ISIN,amountEUR:1000,holdNetEUR:27,switchNetEUR:42,incrementalEUR:15};
 const snapshot={id:'fixture',source:{collectedAt:AS_OF-1000},cashEUR:123,
  positions:[{id:OTHER,quantity:12,marketValueEUR:1000,costBasisEUR:800}],
  observedAllocation:{totalObservedEUR:1000},rankings:[{id:ISIN,netMeanEUR:100}],
  reallocation:{scenarios:[proposal],proposals:[proposal],scenarioCoverage:{qualifiedPairs:1},byPosition:[{
   fromId:OTHER,fromName:'Holding',horizons:[{horizonDays:365,holdNetEUR:27,holdP10EUR:-19,
    decision:'conditional_review',scenarios:[proposal],lastComparison:{status:'last_observed',scenarios:[proposal]}}]
  }]}};
 const before=structuredClone(snapshot),filtered=filterStableSnapshot(snapshot,emptyStableContext(AS_OF));
 assert.deepEqual(snapshot,before,'source snapshot and archived scenarios remain untouched');
 assert.deepEqual(filtered.positions,before.positions);
 assert.deepEqual(filtered.source,before.source);
 assert.deepEqual(filtered.observedAllocation,before.observedAllocation);
 assert.equal(filtered.cashEUR,123);
 assert.deepEqual(filtered.rankings,[]);
 assert.deepEqual(filtered.reallocation.scenarios,[]);
 assert.deepEqual(filtered.reallocation.proposals,[]);
 const group=filtered.reallocation.byPosition[0].horizons[0];
 assert.equal(filtered.reallocation.byPosition[0].fromId,OTHER);
 assert.equal(group.holdNetEUR,27);
 assert.equal(group.holdP10EUR,-19);
 assert.deepEqual(group.scenarios,[]);
 assert.deepEqual(group.lastComparison.scenarios,[]);
});

test('legacy purchase suggestions are removed while holding risk action and news survive',()=>{
 const review={asOf:AS_OF,summary:'Posizione detenuta osservata',coverage:'Dati originali',
  opportunities:[{isin:ISIN,exchange:'TIB',status:'available'}],switches:[{toId:ISIN,brief:'Acquista'}],
  positions:[{isin:OTHER,name:'Holding',action:'Rivedi il peso',marketValueEUR:1000,weightPct:60,
   detail:'Vecchia proposta di acquisto',alternative:{kind:'switch',toIsin:ISIN}}],
  news:[{title:'Fonte datata',source:'Emittente',publishedAt:AS_OF-60000,url:'https://example.test/announcement'}]};
 const before=structuredClone(review),filtered=filterStableReview(review,emptyStableContext(AS_OF));
 assert.deepEqual(review,before,'original report remains unchanged');
 assert.deepEqual(filtered.opportunities,[]);
 assert.deepEqual(filtered.switches,[]);
 assert.equal(filtered.positions[0].alternative,null);
 assert.equal(filtered.positions[0].action,'Rivedi il peso');
 assert.equal(filtered.positions[0].marketValueEUR,1000);
 assert.equal(filtered.positions[0].weightPct,60);
 assert.deepEqual(filtered.news,before.news);
 assert.equal(filtered.summary,before.summary);
});

test('null bar and calendar entries fail closed instead of throwing',()=>{
 const bar=evidenceFor();bar.bars[200]=null;
 assert.doesNotThrow(()=>notEligible(bar));
 const calendar=evidenceFor();calendar.calendar.sessions=[null];
 assert.doesNotThrow(()=>notEligible(calendar));
 const absent=evidenceFor();absent.calendar=null;
 assert.doesNotThrow(()=>notEligible(absent));
});

test('configuration cannot weaken the declared stability or data-quality limits',()=>{
 for(const policy of [{maxDrawdownPct:1.01},{maxBarDropPct:.51},{maxDrawdownEpisodes:3},
  {episodeThresholdPct:.31},{minSessionCoverage:.89},{maxGapMs:900001},{maxAgeMs:120001},
  {cadenceMs:900000},{maxDrawdownPct:-1},{maxBarDropPct:NaN}]){
  assert.equal(notEligible(evidenceFor(),{policy}).reason,'invalid_policy');
 }
 assert.equal(evaluate(evidenceFor(),{policy:{maxDrawdownPct:.5,maxBarDropPct:.25,
  maxDrawdownEpisodes:1,episodeThresholdPct:.2,minSessionCoverage:.95,maxGapMs:600000,maxAgeMs:90000}}).eligible,true);
});
