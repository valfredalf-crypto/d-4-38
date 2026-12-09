import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import engine from '../algsto/algsto-model.cjs';
import {heldWeeklyFit} from '../autorun/balanced-holdings.mjs';
import {candidateTermFits, targetLeg, targetTerms} from '../autorun/target-term-fits.mjs';

const day=86400000, now=Date.UTC(2026,11,9), id='IE00B3XXRP09';
function chart(count){
 const last=now-3*day, old=last-(count-1)*7*day;
 return {exchangeId:'TIB',currencyId:'EUR',resolution:7*day,aggregates:Array.from({length:count},(_,i)=>({
  time:old+i*7*day,close:100*Math.exp(i*.001+.022*Math.sin(i/10)+.012*Math.cos(i/6))}))};
}
test('all five investment terms use matured close-to-close EUR observations and exactly one executable book',()=>{
 const c=chart(261),fits=candidateTermFits(engine,id,c,now,'etf');
 const old=heldWeeklyFit(engine,id,c,now,'etf','1y');
 assert.deepEqual(fits[365].factors,old.factors);
 const price=old.referenceCloseEUR;
 const quote={isin:id,exchange:'TIB',currency:'EUR',bid:price-.01,ask:price+.01,bidAt:now-75,askAt:now-100,bidSize:2000,askSize:2000};
 for(const [days,key] of targetTerms){
  const fit=fits[days];assert.equal(fit.key,key);assert.equal(fit.status,'available');
  const z=engine.price(fit,{capital:5000,asOf:now,assetType:'etf',marketOpen:true,quote}), leg=targetLeg(fit,quote,z);
  assert.equal(leg.horizonDays,days);assert.equal(leg.quoteAt,now-100);assert.equal(leg.book.ask,quote.ask);
  assert.equal(leg.gross.factors.length,48);assert.ok(leg.outcomeCount>=8);
  assert.ok(leg.nonOverlappingOutcomes>=1);assert.equal(leg.calibrated,false);
  assert.ok(leg.walkForwardCount>=0&&leg.walkForwardCount<=12);
 }
 assert.equal(fits[1095].walkForwardCount,0);assert.equal(fits[1095].nonOverlappingOutcomes,1);
 assert.ok(fits[30].walkForwardCount>0);assert.ok(fits[183].walkForwardCount>0);
 assert.notDeepEqual(fits[1095].factors,fits[365].factors.map(x=>x**3));
 const small=candidateTermFits(engine,id,chart(153),now,'stock');
 assert.equal(small[1095].status,'unavailable');assert.ok(small[1095].reason);
});
test('the installed collector pins the exact extended engine and preserves the default screener horizons',()=>{
 const canonical=fs.readFileSync(new URL('../algsto/algsto-model.cjs',import.meta.url));
 assert.deepEqual(canonical,fs.readFileSync(new URL('../algsto-tools/algsto-model.cjs',import.meta.url)));
 const digest=createHash('sha256').update(canonical).digest('hex');
 assert.ok(fs.readFileSync(new URL('../autorun/balanced-candidates.mjs',import.meta.url),'utf8').includes(digest));
 assert.deepEqual(engine.horizons,['1w','3m','6m','1y']);assert.deepEqual(engine.portfolioHorizons,['1m','3m','6m','1y','3y']);
});
