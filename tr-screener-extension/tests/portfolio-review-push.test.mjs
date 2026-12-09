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
