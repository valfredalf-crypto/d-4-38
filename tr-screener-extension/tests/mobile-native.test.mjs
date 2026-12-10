import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
async function setup(t,verified){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'tr-native-mobile-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const copies={'mobile/segnali/last-complete-analysis.mjs':'autorun/mobile/segnali/last-complete-analysis.mjs','mobile/segnali/market-generation.mjs':'autorun/mobile/segnali/market-generation.mjs','mobile/segnali/portfolio-cash.mjs':'autorun/mobile/segnali/portfolio-cash.mjs','tr-push-host.mjs':'autorun/tr-push-host.mjs','mobile/reallocation.mjs':'autorun/mobile/reallocation.mjs','mobile/segnali/mobile-host.mjs':'autorun/mobile/segnali/mobile-host.mjs','mobile/segnali/mobile-sync.mjs':'autorun/mobile/segnali/mobile-sync.mjs','mobile/segnali/mobile/snapshot.mjs':'autorun/mobile/segnali/mobile/snapshot.mjs','mobile/segnali/screen-rankings.mjs':'autorun/mobile/segnali/screen-rankings.mjs','mobile/segnali/switch-scenarios.mjs':'autorun/mobile/segnali/switch-scenarios.mjs','stable-growth-filter.mjs':'autorun/stable-growth-filter.mjs','weekly-trend-evidence.mjs':'autorun/weekly-trend-evidence.mjs'};
 for(const [to,from]of Object.entries(copies)){await fs.mkdir(path.dirname(path.join(dir,to)),{recursive:true});await fs.copyFile(path.join(root,from),path.join(dir,to));}
 const cache=path.join(dir,'push/data/cache');await fs.mkdir(cache,{recursive:true});await fs.mkdir(path.join(dir,'push/lib'),{recursive:true});
 await fs.writeFile(path.join(dir,'push/package.json'),'\{"type":"module"\}');
 await fs.writeFile(path.join(cache,'push-iscritti.json'),JSON.stringify([{endpoint:'https://test.invalid/selected',keys:{p256dh:'fake',auth:'fake'}},{endpoint:'https://test.invalid/other',keys:{p256dh:'fake',auth:'fake'}}]));
 await fs.writeFile(path.join(cache,'push-vapid.json'),JSON.stringify({publicKey:'fake',privateKey:'fake'}));
 if(verified)await fs.writeFile(path.join(cache,'push-segnali-target.json'),JSON.stringify({channel:'segnali',verifiedBy:'user_device_id',endpointHash:createHash('sha256').update('https://test.invalid/selected').digest('hex')}));
 await fs.writeFile(path.join(dir,'push/lib/webpush.js'),`import fs from 'node:fs/promises';export async function sendPush(sub,m){await fs.writeFile(${JSON.stringify(path.join(dir,'mock-delivery.json'))},JSON.stringify({endpoint:sub.endpoint,kind:m.kind}));return {ok:true,status:201};}`);
 return dir;
}
async function invoke(dir,override){
 const now=Date.now(),mobilePortfolio={kind:'tr-portfolio-dom-v1',source:{kind:'trade-republic-session',method:'passive_visible_dom',collectedAt:now,portfolioWidgetComplete:true},positions:[{id:'US1234567890',name:'PRIVATE_FIXTURE',marketValueEUR:1000}],portfolioValueEUR:1000,cashEUR:null};
 const bytes=Buffer.from(JSON.stringify(override || {mobilePortfolio})),header=Buffer.alloc(4);header.writeUInt32LE(bytes.length);
 return await new Promise((resolve,reject)=>{const child=spawn(process.execPath,[path.join(dir,'tr-push-host.mjs')],{stdio:['pipe','pipe','pipe']}),chunks=[];let err='';child.stdout.on('data',d=>chunks.push(d));child.stderr.on('data',d=>err+=d);child.on('error',reject);child.on('close',code=>{try{assert.equal(code,0,err);const out=Buffer.concat(chunks);assert.equal(out.readUInt32LE(0),out.length-4);resolve(JSON.parse(out.subarray(4)));}catch(e){reject(e);}});child.stdin.end(Buffer.concat([header,bytes]));});
}
test('real native framing forwards a reconciled capture only to the selected Segnali endpoint',async t=>{
 const dir=await setup(t,true),r=await invoke(dir);
 assert.equal(r.stored,true);assert.equal(r.sent,1);assert.equal(r.lastHttp,201);assert.equal(r.deviceReceiptVerified,false);
 assert.ok(!JSON.stringify(r).includes('PRIVATE_FIXTURE'));assert.ok(!JSON.stringify(r).includes('1000'));
 assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir,'mock-delivery.json'),'utf8')),{endpoint:'https://test.invalid/selected',kind:'tr-portfolio-snapshot-v1'});
});
test('native adapter stores privately but sends nothing without verified channel selection',async t=>{
 const dir=await setup(t,false),r=await invoke(dir);assert.equal(r.stored,true);assert.equal(r.sent,0);assert.equal(r.pushStatus,'not_sent');await assert.rejects(fs.stat(path.join(dir,'mock-delivery.json')),{code:'ENOENT'});
});
test('parallel native processes cannot write/send the same snapshot transaction twice',async t=>{
 const dir=await setup(t,true),calls=path.join(dir,'delivery-calls.txt');
 await fs.writeFile(path.join(dir,'push/lib/webpush.js'),`import fs from 'node:fs/promises';export async function sendPush(){await new Promise(r=>setTimeout(r,300));await fs.appendFile(${JSON.stringify(calls)},'one\\n');return {ok:true,status:201};}`);
 const results=await Promise.all([invoke(dir),invoke(dir)]);
 assert.equal(results.reduce((n,r)=>n+(r.sent || 0),0),1);assert.equal(results.filter(r=>r.pushStatus==='busy').length,1);
 assert.equal((await fs.readFile(calls,'utf8')).trim().split('\n').length,1);await assert.rejects(fs.stat(path.join(dir,'mobile/private/sync.lock')),{code:'ENOENT'});
});
test('a failed verified send still releases the native transaction lock',async t=>{
 const dir=await setup(t,true);await fs.writeFile(path.join(dir,'push/lib/webpush.js'),`export async function sendPush(){throw Error('fixture transport failure');}`);
 const r=await invoke(dir);assert.equal(r.pushStatus,'failed');await assert.rejects(fs.stat(path.join(dir,'mobile/private/sync.lock')),{code:'ENOENT'});
});

test('native companion heartbeat stores only enumerated phase and time, without an alert',async t=>{
 const dir=await setup(t,true),privateDir=path.join(dir,'mobile/private'),from=Date.now();
 assert.equal((await invoke(dir,{mobileCompanion:{role:'companion',phase:'captured',name:'PRIVATE_FIXTURE',amount:1234}})).ok,true);
 const status=JSON.parse(await fs.readFile(path.join(privateDir,'companion-health-companion.json'),'utf8'));
 assert.deepEqual(Object.keys(status).sort(),['at','phase','role']);
 assert.equal(status.phase,'captured');assert.ok(status.at>=from);
 assert.equal((await invoke(dir,{mobileCompanion:{role:'../invalid',phase:'captured'}})).ok,false);
 await assert.rejects(fs.stat(path.join(dir,'mock-delivery.json')),{code:'ENOENT'});
});
