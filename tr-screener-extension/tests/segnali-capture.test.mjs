import test from 'node:test';
import assert from 'node:assert/strict';
import {summarize} from '../autorun/mobile/segnali/mobile-sync.mjs';
import {sanitizeCapture} from '../autorun/mobile/segnali/mobile-host.mjs';
const now=Date.now();
const capture=()=>({kind:'tr-portfolio-dom-v1',source:{kind:'trade-republic-session',method:'passive_visible_dom',accountContext:'fixture-same-document',collectedAt:now,portfolioWidgetComplete:true},positions:[{id:'US1234567890',name:'Fixture',marketValueEUR:1000,quantity:10,quantityObservedAt:now,avgPurchaseUIEUR:80,costBasisKnown:true,unitCostBasisEUR:80}],portfolioValueEUR:1000,cashEUR:100,cashObservedAt:now,cashAccountContext:'fixture-same-document'});

test('visible acquisition never promotes a UI average to a certified tax basis',()=>{
  const s=sanitizeCapture(capture(),now);
  assert.equal(s.positions[0].quantity,10);assert.equal(s.positions[0].avgPurchaseUIEUR,80);
  assert.equal(s.positions[0].quantityObservedAt,now);
  assert.equal(s.positions[0].costBasisKnown,false);assert.equal(s.positions[0].unitCostBasisEUR,null);
  assert.equal(s.source.portfolioComplete,false);assert.equal(s.source.scope,'brokerage_visible_panel');assert.equal(s.source.quoteTimeKnown,false);
});
test('unreconciled or duplicated visible positions do not replace a good capture',()=>{
  const a=capture();a.portfolioValueEUR=2000;assert.throws(()=>sanitizeCapture(a,now),/Totale EUR/);
  const b=capture();b.source.portfolioWidgetComplete=false;assert.throws(()=>sanitizeCapture(b,now),/non riconciliato/);
  const c=capture();c.positions.push({...c.positions[0]});assert.throws(()=>sanitizeCapture(c,now),/duplicata/);
  const d=capture();d.positions[0].marketValueEUR=0;d.portfolioValueEUR=0;
  assert.throws(()=>sanitizeCapture(d,now),/Valore EUR posizione/);
});
test('stale quantities and cash remain unknown, without zero filling',()=>{
  const raw=capture();raw.positions[0].quantityObservedAt=now-16*60000;raw.cashObservedAt=now-16*60000;
  const s=sanitizeCapture(raw,now);assert.equal(s.positions[0].quantity,null);assert.equal(s.positions[0].avgPurchaseUIEUR,null);
  assert.equal(s.positions[0].quantityObservedAt,null);assert.equal(s.cashEUR,null);
});

test('a signed observed account balance remains distinct from unobserved cash and position values',()=>{
  const raw=capture();raw.cashEUR=-12.34;
  assert.equal(sanitizeCapture(raw,now).cashEUR,-12.34);
  raw.cashEUR='-12.34';assert.equal(sanitizeCapture(raw,now).cashEUR,null);
  raw.cashEUR=-12.34;raw.positions[0].marketValueEUR=-12.34;
  assert.throws(()=>sanitizeCapture(raw,now),/Valore EUR posizione/);
});

test('official cash retains its original time, sign and matching scope on every reprice',()=>{
 const raw=capture();raw.cashEUR=-.03;raw.cashObservedAt=now-899000;
 const source=sanitizeCapture(raw,now);
 const early=summarize(source,now+1000),late=summarize(source,now+1001);
 assert.equal(early.cashObservedAt,raw.cashObservedAt);assert.equal(early.cashEUR,-.03);
 assert.equal(early.source.collectedAt,raw.source.collectedAt);
 assert.equal(late.cashEUR,null);assert.equal(late.cashObservedAt,null);
 assert.ok(!JSON.stringify(early).includes(raw.source.accountContext));
 for(const [scope,cashAt] of [['different-scope-context',now],[null,now],['fixture-same-document',now+1],['fixture-same-document',now-900001]]){
  const altered={...raw,cashAccountContext:scope,cashObservedAt:cashAt};
  assert.equal(sanitizeCapture(altered,now).cashEUR,null);
 }
 const another={...source,source:{...source.source,accountContext:'other-opened-account'}};
 assert.equal(summarize(another,now).cashEUR,null);
 const legacy={...source};delete legacy.cashObservedAt;
 assert.equal(summarize(legacy,now).cashEUR,null);
});
