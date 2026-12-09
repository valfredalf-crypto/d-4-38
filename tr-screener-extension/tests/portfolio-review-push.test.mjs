import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {gunzipSync} from 'node:zlib';
import {createHash,randomBytes} from 'node:crypto';
import {fitPortfolioReview,sendPortfolioReview} from '../autorun/portfolio-review-push.mjs';
const now=Date.now(),slot=Math.floor(now/1800000)*1800000;
const fixture=(count=4)=>({slotAt:slot,asOf:now,sourceAt:now-6000,summary:'Criteri di verifica',coverage:'Rilevazione recente',screenCoverage:'2 schede',
 news:[{source:'Fonte QA',title:'Titolo verificato',url:'https://example.com/mercati',scope:'mercato',publishedAt:now-10000}],
 positions:Array.from({length:count},(_,i)=>({isin:'XX'+String(i).padStart(10,'0'),name:'Fondo '+i,action:'Rivaluta',detail:'Dettaglio riservato della posizione.'}))});
const decode=m=>JSON.parse(gunzipSync(Buffer.from(m.data,'base64')));
async function setup(t,mode='ok'){
 const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'qa-tr-review-'));t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
 const root=path.join(tmp,'push'),cache=path.join(root,'data','cache');await fs.mkdir(cache,{recursive:true});await fs.mkdir(path.join(root,'lib'));
 const endpoint='https://example.invalid/fixture';
 for(const [name,value] of Object.entries({'push-iscritti.json':[{endpoint,keys:{auth:'TEST_AUTH',p256dh:'TEST_KEY'}}],'push-vapid.json':{},
  'push-segnali-target.json':{channel:'segnali',verifiedBy:'user_device_id',endpointHash:createHash('sha256').update(endpoint).digest('hex')}}))await fs.writeFile(path.join(cache,name),JSON.stringify(value));
 await fs.writeFile(path.join(root,'package.json'),'{"type":"module"}');
 await fs.writeFile(path.join(root,'lib','webpush.js'),"import fs from 'node:fs/promises';export async function sendPush(sub,m){await fs.appendFile("+JSON.stringify(path.join(tmp,'calls'))+",'1');"+(mode==='throw'?"throw Error('offline')":mode==='reject'?"return {ok:false,status:429}":"return {ok:true,status:201}")+";}");
 return {root,tmp,cache};
}
test('four positions and sources remain private and complete in a single message',()=>{
 const r=fitPortfolioReview(fixture(),now),d=decode(r.message);assert.equal(r.positionsIncluded,4);assert.equal(r.compact,false);
 assert.equal(d.positionsTotal,4);assert.match(d.body,/Fondo 3/);assert.match(d.body,/https:\/\/example.com\/mercati/);
 assert.doesNotMatch(JSON.stringify(r.message),/Fondo|Titolo verificato/);assert.ok(r.payloadBytes<=3000);
});
test('large holdings list is clearly marked and total stays correct',()=>{
 const r=fixture(500);r.positions.forEach(p=>{p.name=randomBytes(50).toString('hex');p.detail=randomBytes(300).toString('hex');});
 const s=fitPortfolioReview(r,now);assert.equal(s.positionsTotal,500);assert.ok(s.positionsIncluded<500);assert.ok(s.payloadBytes<=3000);assert.match(decode(s.message).body,/su 500/);
});
test('after accepting a stable slot, retries cannot send it twice',async t=>{
 const f=await setup(t),review=fixture();
 const r=await Promise.all([sendPortfolioReview({...f,review,now}),sendPortfolioReview({...f,review,now})]);assert.equal(r.filter(x=>x.sent).length,1);
 assert.equal((await sendPortfolioReview({...f,review,now})).status,'already_sent');assert.equal(await fs.readFile(path.join(f.tmp,'calls'),'utf8'),'1');
 const archived=JSON.parse(await fs.readFile(path.join(f.tmp,'mobile','private','revisioni',slot+'.json'),'utf8'));assert.equal(archived.positions.length,4);
 assert.equal((await sendPortfolioReview({...f,review,now:slot+1800001})).status,'expired_slot');
});
test('delivery ambiguity prevents a second notification; explicit rejection may be retried',async t=>{
 for(const mode of ['throw','reject']){
  const f=await setup(t,mode),review=fixture();const first=await sendPortfolioReview({...f,review,now});const again=await sendPortfolioReview({...f,review,now});
  assert.equal(first.status,mode==='throw'?'delivery_unconfirmed':'rejected');assert.equal(again.sent,0);
  assert.equal(await fs.readFile(path.join(f.tmp,'calls'),'utf8'),mode==='throw'?'1':'11');
 }
});
test('both horizons and metrics preserve separate leaders, sources and missing estimates',()=>{
 const review=fixture(4);review.opportunities=[
  {horizonDays:7,metric:'net',status:'available',isin:'IE00B4L5Y983',name:'Leader netto',sourceScreen:'ETF selezione 2',capitalEUR:5000,netEUR:17,probability:0.65,p10EUR:-49,growthPct:0.55,bid:9.12,ask:9.1295,quoteAt:now-1000,exchange:'TIB',currency:'EUR',netMarginPct:.34,priceLabel:'Prezzo conveniente'},
  {horizonDays:7,metric:'growth',status:'available',isin:'US29084Q1004',name:'Leader crescita',sourceScreen:'Azioni selezione 2',capitalEUR:5000,netEUR:13,probability:0.5,p10EUR:-96,growthPct:0.8,bid:1,ask:1.01,quoteAt:now,exchange:'TIB',currency:'EUR',netMarginPct:.26,priceLabel:'Prezzo conveniente'},
  {horizonDays:365,metric:'both',status:'unavailable',reason:'Storico insufficiente.'}];
 const r=fitPortfolioReview(review,now),b=decode(r.message).body;
 assert.match(b,/7 giorni · netto — Leader netto · IE00B4L5Y983/);assert.match(b,/Azioni selezione 2/);assert.match(b,/65%/);assert.match(b,/10° percentile/);assert.match(b,/lettera 9,1295/);assert.match(b,/margine netto atteso al prezzo lettera 0,34%/);assert.match(b,/rialzo atteso 0,8%/);assert.match(b,/1 anno · netto e crescita — Storico insufficiente/);
 review.positions=fixture(500).positions.map(p=>({...p,name:randomBytes(50).toString('hex')}));
 const compact=fitPortfolioReview(review,now);assert.ok(compact.positionsIncluded<500);for(const text of ['Leader netto','Leader crescita','Storico insufficiente'])assert.ok(decode(compact.message).body.includes(text));
 review.opportunities[0].quoteAt=now-120001;review.opportunities[1].netMarginPct=-1;const invalid=decode(fitPortfolioReview(review,now).message).body;assert.doesNotMatch(invalid,/Leader netto|Leader crescita/);assert.match(invalid,/Quotazione denaro/);assert.match(invalid,/Margine netto positivo/);
});
