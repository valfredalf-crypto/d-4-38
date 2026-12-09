import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const content = readFileSync(new URL('../content.js', import.meta.url), 'utf8');
const start = content.indexOf('  function algPaintDaily(');
const end = content.indexOf('  function algPaintObserved(', start);
assert.ok(start > 0 && end > start);

test('Algsto shows trade-relative daily change with the original venue and timestamp, then expires it from live display', () => {
  const cell = {style:{}};
  const row = {isin:'DE0007164600'};
  let packet;
  const draw = runInNewContext(content.slice(start,end)+'; algPaintDaily', {
    algObservedKeys:new WeakMap(), dailyTickerEvidence: ()=>packet,
    algPct:n=>n.toFixed(2)+'%', algWhen:v=>String(v)
  });
  const now=Date.UTC(2026,11,9,18);
  packet={valuePct:1,status:'fresh',lastPrice:202,previousClose:200,tradeAt:now,exchange:'LSX',currency:'EUR'};
  draw(cell,row,now);
  assert.match(cell.textContent,/\+1\.00%\nLive/); assert.match(cell.title,/200 → ultimo scambio 202 EUR/);
  packet={...packet,valuePct:-1,status:'fresh',lastPrice:198,tradeAt:now+1000};
  draw(cell,row,now+1000); assert.match(cell.textContent,/-1\.00%\nLive/);
  packet={...packet,status:'stale'};
  draw(cell,row,now+122000);assert.match(cell.textContent,/-1\.00%\nUltimo dato/);assert.ok(cell.textContent.includes(String(now+1000)));
  packet={status:'missing',valuePct:null};
  draw(cell,row,now+123000);assert.equal(cell.textContent,'n.d.');
});
