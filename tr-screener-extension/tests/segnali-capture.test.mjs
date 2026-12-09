import test from 'node:test';
import assert from 'node:assert/strict';
import {sanitizeCapture} from '../autorun/mobile/segnali/mobile-host.mjs';
const now=Date.now();
const capture=()=>({kind:'tr-portfolio-dom-v1',source:{kind:'trade-republic-session',method:'passive_visible_dom',collectedAt:now,portfolioWidgetComplete:true},positions:[{id:'US1234567890',name:'Fixture',marketValueEUR:1000,quantity:10,quantityObservedAt:now,avgPurchaseUIEUR:80,costBasisKnown:true,unitCostBasisEUR:80}],portfolioValueEUR:1000,cashEUR:100,cashObservedAt:now});

test('visible acquisition never promotes a UI average to a certified tax basis',()=>{
  const s=sanitizeCapture(capture(),now);
  assert.equal(s.positions[0].quantity,10);assert.equal(s.positions[0].avgPurchaseUIEUR,80);
  assert.equal(s.positions[0].costBasisKnown,false);assert.equal(s.positions[0].unitCostBasisEUR,null);
  assert.equal(s.source.portfolioComplete,false);assert.equal(s.source.scope,'brokerage_visible_panel');assert.equal(s.source.quoteTimeKnown,false);
});
test('unreconciled or duplicated visible positions do not replace a good capture',()=>{
  const a=capture();a.portfolioValueEUR=2000;assert.throws(()=>sanitizeCapture(a,now),/Totale EUR/);
  const b=capture();b.source.portfolioWidgetComplete=false;assert.throws(()=>sanitizeCapture(b,now),/non riconciliato/);
  const c=capture();c.positions.push({...c.positions[0]});assert.throws(()=>sanitizeCapture(c,now),/duplicata/);
});
test('stale quantities and cash remain unknown, without zero filling',()=>{
  const raw=capture();raw.positions[0].quantityObservedAt=now-16*60000;raw.cashObservedAt=now-16*60000;
  const s=sanitizeCapture(raw,now);assert.equal(s.positions[0].quantity,null);assert.equal(s.positions[0].avgPurchaseUIEUR,null);assert.equal(s.cashEUR,null);
});

test('a signed observed account balance remains distinct from unobserved cash and position values',()=>{
  const raw=capture();raw.cashEUR=-12.34;
  assert.equal(sanitizeCapture(raw,now).cashEUR,-12.34);
  raw.cashEUR='-12.34';assert.equal(sanitizeCapture(raw,now).cashEUR,null);
  raw.cashEUR=-12.34;raw.positions[0].marketValueEUR=-12.34;
  assert.throws(()=>sanitizeCapture(raw,now),/Valore EUR posizione/);
});
