import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const source = fs.readFileSync(new URL('../content.js', import.meta.url), 'utf8');
function section(a,b) { const i=source.indexOf(a), j=source.indexOf(b,i+1); assert.ok(i>=0&&j>i); return source.slice(i,j); }
function fixture(scope=2) {
  const now=Date.parse('2026-12-09T14:12:00Z'), expires=[], dt={subTree:{el:{nodeType:1}}}, ast={props:{columns:[{id:'change'}]}};
  const attributes=new Set(), span={textContent:'',style:{},title:'',hasAttribute:k=>attributes.has(k),toggleAttribute:(k,value)=>value?attributes.add(k):attributes.delete(k)};
  const native={textContent:'—'}, children=[native]; const cell={childNodes:children,getAttribute:()=> 'change',parentElement:dt.subTree.el,
    closest:()=>null, querySelector:q=>q==='.trsort-eur'&&children.includes(span)||q==='[data-trsort-day-ticker]'&&attributes.has('data-trsort-day-ticker')?span:null,
    appendChild:s=>children.push(s),get textContent(){return children.map(c=>c.textContent).join(' ');}};
  let calls=0;
  const ctx=vm.createContext({document:{createElement:()=>span},fmtN:v=>(v>0?'+':'')+String(v),euroTxt:v=>v*100+' €',
    observedTimeFormat:{format:()=> '15:12:00'},observedDateTimeFormat:{format:()=> '09/12/2026, 15:12:00'},
    dailyTickerEvidence:r=>{calls++;return r.evidence;}, trackObservedExpiry:t=>expires.push(t), PG_EXECUTABLE_MAX_AGE:120000,
    nativeDailyId:ids=>ids.find(id=>id==='change')});
  vm.runInContext(section('  const dailyColumnOwners =','  // Move only managed')+section('  function parseNum(cell) {','  function collectLive()'),ctx);
  ctx.rememberDailyOwner(ast,dt,scope);
  const evidence={status:'fresh',valuePct:-1.25, tradeAt:now,lastPrice:98.75,previousClose:100,currency:'EUR',exchange:'TIB'};
  const paint=(item=evidence,ok=true)=>ctx.paintGiorno(cell,{}, {ok,row:{evidence:item}});
  return {ctx,cell,native,span,now,expires,evidence,paint,calls:()=>calls};
}
test('native zero wins, fresh supplemental percentage schedules expiry, stale data shows its date and never enters native sort',()=>{
  const f=fixture();f.native.textContent='0,00 %';f.paint();assert.equal(f.span.textContent,'0 €');assert.equal(f.calls(),0);
  f.native.textContent='—';f.paint();assert.match(f.span.textContent,/Oggi -1.25% · ticker 15:12/);assert.equal(f.ctx.parseNum(f.cell),null);
  assert.deepEqual(f.expires,[f.now+120001]);
  f.paint({...f.evidence,status:'stale'});assert.match(f.span.textContent,/ultimo dato 09\/12\/2026/);assert.match(f.span.title,/ordinamento nativo/);
  f.paint({status:'missing',valuePct:null});assert.equal(f.span.textContent,'');
  f.native.textContent='-0,50 %';f.paint();assert.equal(f.span.textContent,'-50 €');assert.ok(!f.span.hasAttribute('data-trsort-day-ticker'));
});
test('unverified identity and other views do not receive the supplemental ticker',()=>{
  const f=fixture();f.paint(f.evidence,false);assert.equal(f.calls(),0);
  const other=fixture(3);other.paint();assert.equal(other.calls(),0);
});
