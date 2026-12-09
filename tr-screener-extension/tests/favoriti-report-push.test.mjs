import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {fitFavoritesReport,sendFavoritesReport} from '../autorun/favoriti-report-push.mjs';
const now=Date.parse('2026-12-10T09:00:30Z'),slot=now-30000;
const fixture=(count=10,eod=false)=>({schema:1,kind:'favorites-observed-report',slotAt:eod?Date.parse('2026-12-10T22:00:00Z'):slot,asOf:eod?Date.parse('2026-12-10T22:00:30Z'):now,status:'ready',schedule:{endOfDay:eod},screenshot:{status:'captured'},coverage:{verifiedFavorites:count*2},rankings:{ETF:Array.from({length:count},(_,i)=>({isin:'XX'+String(i).padStart(10,'0'),name:randomBytes(80).toString('hex'),returnPct:2-i/10})),stock:Array.from({length:count},(_,i)=>({isin:'YY'+String(i).padStart(10,'0'),name:randomBytes(80).toString('hex'),returnPct:2-i/10}))}});
async function setup(t,mode='ok'){
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'favorites-push-'));t.after(()=>fs.rm(directory,{recursive:true,force:true}));const root=path.join(directory,'push'),cache=path.join(root,'data','cache');await fs.mkdir(cache,{recursive:true});await fs.mkdir(path.join(root,'lib'));
 const endpoint='https://example.invalid/fixture';
 for(const [name,value] of Object.entries({'push-iscritti.json':[{endpoint,keys:{auth:'TEST_AUTH',p256dh:'TEST_KEY'}}],'push-vapid.json':{},'push-segnali-target.json':{channel:'segnali',verifiedBy:'user_device_id',endpointHash:createHash('sha256').update(endpoint).digest('hex')}}))await fs.writeFile(path.join(cache,name),JSON.stringify(value));
 await fs.writeFile(path.join(root,'package.json'),'{"type":"module"}');await fs.writeFile(path.join(root,'lib','webpush.js'),"import fs from 'node:fs/promises';export async function sendPush(sub,m){await fs.appendFile("+JSON.stringify(path.join(directory,'calls'))+",'1');"+(mode==='throw'?"throw Error('offline')":mode==='reject'?"return {ok:false,status:429}":"return {ok:true,status:201}")+";}");return {root,directory};
}
test('all twenty ISIN and percentages fit legacy info payload under 3000 bytes',()=>{
 const r=fixture(),p=fitFavoritesReport(r);assert.ok(p.payloadBytes<=3000);assert.equal(p.rowsIncluded,20);assert.equal(p.message.kind,'info');assert.equal(p.message.title,'TR Segnali · Preferiti');
 for(const row of [...r.rankings.ETF,...r.rankings.stock])assert.ok(p.message.detail.body.includes(row.isin));assert.doesNotMatch(p.message.body,/XX|YY/);
});
test('empty and blocked reports do not pad invented entries',()=>{
 const r=fixture(0);r.status='blocked';const p=fitFavoritesReport(r);assert.equal(p.rowsIncluded,0);assert.match(p.message.detail.body,/classifica sospesa/);assert.match(p.message.detail.body,/Non disponibile/);
});
test('combined EOD includes all rows or explicitly labels omission without losing 30m rows',()=>{
 const r=fixture(10,true);r.endOfDay={};for(const k of ['finalDaily','maximumObservedDaily'])r.endOfDay[k]={ETF:r.rankings.ETF.map(x=>({...x,dailyPct:3})),stock:r.rankings.stock.map(x=>({...x,dailyPct:3}))};
 const p=fitFavoritesReport(r,{drive:{folderVerified:true,folderUrl:'https://drive.google.com/drive/folders/verified_test'}});assert.ok(p.payloadBytes<=3000);assert.equal(p.rowsTotal,60);assert.ok(p.rowsIncluded>=20);assert.match(p.message.detail.body,/fine giornata|giornaliero|Giorno finale/);for(const row of [...r.rankings.ETF,...r.rankings.stock])assert.ok(p.message.detail.body.includes(row.isin));
});
test('unverified or arbitrary links never go to app',()=>{
 const r=fixture();assert.doesNotMatch(fitFavoritesReport(r,{drive:{folderVerified:false,folderUrl:'https://drive.google.com/drive/folders/test'}}).message.detail.body,/https:\/\/drive/);
 assert.doesNotMatch(fitFavoritesReport(r,{drive:{folderVerified:true,folderUrl:'https://evil.invalid/test'}}).message.detail.body,/evil/);
});
test('accepted slot is idempotent and ambiguous delivery cannot resend',async t=>{
 for(const mode of ['ok','throw','reject']){
  const f=await setup(t,mode),report=fixture();const first=await sendFavoritesReport({...f,report,now}),second=await sendFavoritesReport({...f,report,now});
  assert.equal(first.status,mode==='ok'?'accepted_by_push_service':mode==='throw'?'delivery_unconfirmed':'rejected');assert.equal(second.status,mode==='ok'?'already_sent':mode==='throw'?'delivery_unconfirmed':'rejected');
  assert.equal(await fs.readFile(path.join(f.directory,'calls'),'utf8'),mode==='reject'?'11':'1');assert.equal(first.deviceReceiptVerified,false);
 }
});
test('parallel send has only one service acceptance and expired slot is not sent',async t=>{
 const f=await setup(t),report=fixture();const results=await Promise.all([sendFavoritesReport({...f,report,now}),sendFavoritesReport({...f,report,now})]);assert.equal(results.filter(x=>x.sent===1).length,1);assert.equal((await sendFavoritesReport({...f,report,now:slot+1800001})).status,'expired_slot');assert.equal(await fs.readFile(path.join(f.directory,'calls'),'utf8'),'1');
});

test('EOD notification discloses semihour sampling and missing archive coverage',()=>{
 const r=fixture(0,true);r.inputEvidence={historyHealth:{status:'current',missingCoverage:true}};
 const result=fitFavoritesReport(r);assert.match(result.message.detail.body,/campioni semiorari/);assert.match(result.message.detail.body,/Archivio incompleto/);assert.ok(result.payloadBytes<=3000);
});
