import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {archiveBook,bookWindow,currentPosition,evaluateTactical,sessionDate} from '../autorun/tactical-model.mjs';
import {runMonitor,authenticatedVenue} from '../autorun/tactical-monitor.mjs';
const DAY=86400000, id='LU0252634307';
const p={isin:id,name:'Test ETF',currency:'EUR',quoteVenue:'LSX',reset:'daily',direction:'long',productType:'ETF',leverage:2,sourceUrl:'https://example.test/issuer'};
const atLocal=(day,hr=12)=>{
 const noon=Date.parse(day+'T12:00:00Z');
 const h=Number(new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Rome',hour:'2-digit',hourCycle:'h23'}).format(noon));
 return noon+(hr-h)*3600000;
};
function tick(mid,stamp){
 return {isin:id,source:'Trade Republic ticker',requestId:id+'.LSX',exchange:'LSX',currency:'EUR',bid:mid*.9998,ask:mid*1.0002,
   receivedAt:stamp+100,bidAt:stamp,askAt:stamp,askSize:1e6,bidSize:1e6,quality:'realtime',marketOpen:true,rawSha256:'c'.repeat(64)};
}
function fixture(n=820){
 const bars=[],archive={schema:1,window:'12:00',days:{}};
 let mid=80,t=Date.parse('2022-01-03T00:00Z');
 for(let i=0;i<n;i++){
   const day=new Date(t).toISOString().slice(0,10),stamp=atLocal(day);
   mid*=i%80<40?1.012:1/1.012;
   bars.push([day,mid]);const q=tick(mid,stamp);archiveBook(archive,p,q,stamp+150);
   do{t+=DAY;}while([0,6].includes(new Date(t).getUTCDay()));
 }
 const now=atLocal(new Date(t).toISOString().slice(0,10))+1000;
 const quote=tick(mid*(n%80<40?1.012:1/1.012),now-300);
 const history={isin:id,exchange:'LSX',currency:'EUR',basis:'daily_close',bars};
 const positions={source:{kind:'trade-republic-session',method:'passive_visible_dom',scope:'brokerage_visible_panel',
   portfolioWidgetComplete:true,portfolioComplete:false,collectedAt:now-6000},positions:[{id,quantity:12,marketValueEUR:1000}]};
 return {now,quote,history,archive,positions};
}
test('real same-slot book evidence is required; daily closes, neighbouring slot or future and stale prices cannot trigger',()=>{
 const f=fixture(),{now,quote,history,archive}=f;
 let evalWith=(q,h,at,a)=>evaluateTactical(p,h,q,null,at,5000,a);
 assert.equal(evalWith(quote,history,now,null).signal,null);
 assert.equal(evalWith(quote,history,now,{...archive,window:'12:15'}).signal,null);
 assert.equal(evalWith({...quote,askAt:now+5},history,now,archive).signal,null);
 assert.equal(evalWith(quote,history,now+130000,archive).signal,null);
 assert.equal(evalWith({...quote,askSize:1},history,now,archive).signal,null);
 assert.equal(evalWith(quote,{...history,exchange:'XETR'},now,archive).signal,null);
 assert.equal(evaluateTactical({...p,productType:'ETN'},history,quote,null,now,5000,archive).signal,null);
 const signal=evalWith(quote,history,now,archive).signal;
 assert.ok(signal);assert.equal(signal.side,'ingresso');assert.equal(signal.validation.window,'12:00');
 assert.ok(signal.netEUR>0 && signal.validation.sampleSize>=20 && signal.validation.trainSize>=24);
 assert.ok(signal.validation.winLowerAdjusted>.5 && signal.validation.meanNetEUR>signal.validation.baselineNetEUR);
 const firstSlot={...archive,days:{...archive.days,[sessionDate(now)]:{[id]:quote}}};
 assert.ok(evalWith(quote,history,now,firstSlot).signal);
 assert.equal(evalWith({...quote,bid:quote.bid*.999999},history,now,firstSlot).signal,null);
 const brokenHistory={...archive,days:Object.fromEntries(Object.entries(archive.days).map(([d,m])=>[d,{[id]:{...m[id],bid:m[id].bid*3,ask:m[id].ask*3}}]))};
 assert.equal(evalWith(quote,history,now,brokenHistory).signal,null);
 const wideHistory={...archive,days:Object.fromEntries(Object.entries(archive.days).map(([d,m])=>[d,{[id]:{...m[id],ask:m[id].bid*1.17}}]))};
 assert.equal(evalWith(quote,history,now,wideHistory).signal,null);
 const changed={...archive,days:Object.fromEntries(Object.entries(archive.days).map(([d,m])=>[d,{[id]:{...m[id],bidAt:m[id].bidAt+600000}}]))};
 assert.equal(evalWith(quote,history,now,changed).signal,null);
});
test('sale requires evidence of a current owned position and sufficient executable EUR depth',()=>{
 const {now,quote,history,archive,positions}=fixture(860);
 const evalWith=(q,holding)=>evaluateTactical(p,history,q,holding,now,5000,archive);
 assert.equal(evalWith(quote,null).signal,null);
 assert.equal(currentPosition({...positions,source:{...positions.source,collectedAt:now-300001}},id,now),null);
 assert.equal(evalWith({...quote,bidSize:2},positions).signal,null);
 const signal=evalWith(quote,positions).signal;
 assert.equal(signal.side,'uscita');assert.equal(signal.held,true);assert.ok(signal.netEUR<0);
 assert.equal(signal.capitalEUR,positions.positions[0].quantity*quote.bid);
});
test('archive preserves first real bid/ask in the slot; later prices, other slots and estimated midpoints do not replace them',()=>{
 const {now,quote}=fixture(10),archive={schema:1,window:'12:00',days:{}};
 assert.equal(bookWindow(now),'12:00');assert.equal(archiveBook(archive,p,quote,now),true);
 assert.equal(archiveBook(archive,p,{...quote,bid:88},now),false);
 assert.equal(archive.days[sessionDate(now)][id].bid,quote.bid);
 assert.equal(archiveBook({schema:1,days:{}},p,{...quote,marketOpen:false},now),false);
 assert.equal(archiveBook({schema:1,days:{}},p,{...quote,receivedAt:now+100},now),false);
});
test('monitor check never sends, notify reserves durably and retry suppresses the same opportunity',async()=>{
 const {now,quote,history,archive}=fixture(),dir=await fs.mkdtemp(path.join(os.tmpdir(),'tactical-test-'));
 try{
  const products=path.join(dir,'products.json'), save=(n,x)=>fs.writeFile(path.join(dir,n),JSON.stringify(x));
  await Promise.all([save('products.json',[p]),save('account-venues.json',{schema:1,rows:{[id]:{isin:id,source:'authenticated_home_instrument_exchange',asOf:now,exchange:'LSX',currency:'EUR'}}}),save('history.json',{generation:'same',rows:{[id]:history}}),
    save('live.json',{generation:'same',rows:{[id]:quote}}),save('book-window-1200.json',archive)]);
  let deliveries=0;
  const opts={asOf:now,now:()=>now,data:dir,root:dir,products,portfolioPath:path.join(dir,'none.json'),
    send:async({evidence})=>{deliveries++;assert.equal(evidence.side,'ingresso');return {status:'accepted_by_push_service',sent:1};}};
  const preview=await runMonitor(opts);assert.equal(preview.eligible,1);assert.equal(deliveries,0);
  assert.equal((await runMonitor({...opts,notify:true})).sent,1);
  await save('book-window-1200.json',archive);
  assert.equal((await runMonitor({...opts,notify:true})).suppressed,1);assert.equal(deliveries,1);
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});

test('broker home venue proof is instrument-specific and absence, disagreement or stale proof fail closed',()=>{
 const now=Date.now(),e={isin:id,exchange:'LSX'},r={isin:id,exchange:'LSX',currency:'EUR',source:'authenticated_executable_quote',asOf:now};
 const receipt=x=>({schema:1,rows:{[id]:x}});
 assert.equal(authenticatedVenue(receipt(r),e,now),true);
 for(const patch of [{source:'public'},{exchange:'TIB'},{isin:'bad'},{currency:'USD'},{asOf:now-86400001},{asOf:now+1}])
   assert.equal(authenticatedVenue(receipt({...r,...patch}),e,now),false);
 assert.equal(authenticatedVenue(null,e,now),false);
 const eTib={isin:id,exchange:'TIB'}, exported={source:'authenticated_native_ticker_export',asOf:now,exchange:'TIB',currency:'EUR',requestId:id+'.TIB'};
 assert.equal(authenticatedVenue(receipt(exported),eTib,now),true);
 assert.equal(authenticatedVenue(receipt({...exported,requestId:id+'.LSX'}),eTib,now),false);
});
