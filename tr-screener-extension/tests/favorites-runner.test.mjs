import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {FAVORITES_SLOTS,favoritesSlot} from '../autorun/favorites-schedule.mjs';
import {runFavoritesReview,mirrorFavoritesReport,favoritesSourceHealth,favoritesHistoryHealth,FAVORITES_HISTORY_MAX_BYTES} from '../autorun/revisione-preferiti.mjs';
const at=Date.parse('2026-12-10T09:00:20Z');
const id='IE00B4L5Y983';
const sha=raw=>createHash('sha256').update(raw).digest('hex');
function fixture(now=at){return {schema:1,kind:'favorites-observed-snapshot',capturedAt:now,source:'Trade Republic authenticated watchlist API v2',favoritesSource:{listId:'test-list',listName:'Preferiti',items:[id],checkedAt:now,statusVerified:true,complete:true,authenticated:true},coverage:{catalogComplete:false},instruments:[{isin:id,name:'Test ETF',assetClass:'ETF',daily:{isin:id,status:'fresh',valuePct:3,lastPrice:103,previousClose:100,tradeAt:now-1000,receivedAt:now,exchange:'TIB',currency:'EUR',source:'Trade Republic ticker.last / ticker.pre',unit:'percent_price_return',referenceBasis:'previous_close'},observations:[{time:now-1801000,receivedAt:now-1800000,price:102,exchange:'TIB',currency:'EUR',source:'Trade Republic ticker.last',basis:'last_trade'}]}]};}
async function setup(t){const directory=await fs.mkdtemp(path.join(os.tmpdir(),'favorites-runner-'));t.after(()=>fs.rm(directory,{recursive:true,force:true}));const privateDir=path.join(directory,'mobile','private');await fs.mkdir(privateDir,{recursive:true});await fs.writeFile(path.join(privateDir,'favorites-observed.json'),JSON.stringify(fixture()));return {directory,privateDir};}
test('32 daily Rome slots exclude 07:00 and 23:30, include weekends and DST',()=>{
 assert.equal(FAVORITES_SLOTS.length,32);assert.equal(FAVORITES_SLOTS[0],'07:30');assert.equal(FAVORITES_SLOTS.at(-1),'23:00');
 for(const iso of ['2026-03-29T05:30:00Z','2026-10-25T06:30:00Z','2026-12-12T06:30:00Z'])assert.equal(favoritesSlot(Date.parse(iso)).allowed,true);
 assert.equal(favoritesSlot(Date.parse('2026-12-10T06:00:00Z')).allowed,false);
 assert.equal(favoritesSlot(Date.parse('2026-12-10T22:30:00Z')).allowed,false);
 assert.equal(favoritesSlot(Date.parse('2026-12-10T22:00:20Z')).endOfDay,true);
});
test('runner uses observed price ratio, captures once and retries channels on immutable slot',async t=>{
 const f=await setup(t);let captures=0,sends=0,mirrors=0;
 const capture=async()=>{captures++;return {status:'panel_unavailable'};};
 const send=async({report})=>{sends++;assert.equal(report.rankings.ETF.length,1);assert.ok(Math.abs(report.rankings.ETF[0].returnPct-(103/102-1)*100)<1e-10);return {status:sends===1?'accepted_by_push_service':'already_sent',sent:sends===1?1:0};};
 const mirror=async()=>{mirrors++;return {status:'mount_unverified'};};
 const first=await runFavoritesReview({...f,now:()=>at,capture,send,mirror});assert.equal(first.screenshot,'panel_unavailable');assert.equal(first.reportStatus,'ready');
 // A price update within the same slot must not rewrite the accepted report.
 await fs.writeFile(path.join(f.privateDir,'favorites-observed.json'),JSON.stringify(fixture(at+60000)));
 const second=await runFavoritesReview({...f,now:()=>at+60000,capture,send,mirror});
 assert.equal(captures,1);assert.equal(sends,2);assert.equal(mirrors,2);assert.equal(second.delivery.status,'already_sent');
 const saved=JSON.parse(await fs.readFile(path.join(first.slotDirectory,'report.json')));assert.equal(saved.asOf,at);assert.equal(sha(await fs.readFile(path.join(first.slotDirectory,'source.json'))),saved.inputEvidence.sourceSha256);
 assert.match(await fs.readFile(path.join(first.slotDirectory,'report.txt'),'utf8'),/non sono guadagni netti/);
});
test('missing baseline remains unavailable and no invented ranking appears',async t=>{
 const f=await setup(t),snapshot=fixture();snapshot.instruments[0].observations=[];await fs.writeFile(path.join(f.privateDir,'favorites-observed.json'),JSON.stringify(snapshot));
 const r=await runFavoritesReview({...f,preview:true,now:()=>at,capture:()=>{throw Error('preview must not capture');},send:()=>{throw Error('preview must not send');}});
 assert.equal(r.baselineStatus,'attesa_baseline');const report=JSON.parse(await fs.readFile(path.join(r.slotDirectory,'report.json')));assert.equal(report.rankings.ETF.length,0);assert.equal(report.coverage.missing30m,1);
});
test('logged out source produces a blocked report without taking a login screenshot',async t=>{
 const f=await setup(t);await fs.writeFile(path.join(f.privateDir,'favorites-observed.json'),JSON.stringify({status:'blocked_auth',favoritesSource:{authenticated:false}}));
 const result=await runFavoritesReview({...f,now:()=>at,capture:()=>{throw Error('must not capture login');},send:async()=>({status:'accepted_by_push_service',sent:1}),mirror:async()=>({status:'mount_unverified'})});
 assert.equal(result.reportStatus,'blocked');assert.equal(result.screenshot,'blocked_auth');
});
test('Drive requires verified sentinel, keeps separate immutable files, detects conflicts',async t=>{
 const f=await setup(t),r=await runFavoritesReview({...f,now:()=>at,capture:async()=>({status:'panel_unavailable'}),send:async()=>({status:'device_unverified'}),mirror:async()=>({status:'mount_unverified'})});
 const manifest=JSON.parse(await fs.readFile(path.join(r.slotDirectory,'manifest.json')));
 assert.equal((await mirrorFavoritesReport({...f,slotDirectory:r.slotDirectory,manifest})).status,'mount_unverified');
 const drive=path.join(f.directory,'only-favorites-drive');await fs.mkdir(drive);const sentinel=Buffer.from('QA ownership sentinel');await fs.writeFile(path.join(drive,'codex-favorites-sentinel.txt'),sentinel);
 await fs.writeFile(path.join(f.privateDir,'codex-favorites-drive-verifica.json'),JSON.stringify({schema:1,kind:'favorites-drive-owner-verification',normalUser:true,verified:drive,folderId:'test_folder',folderUrl:'https://drive.google.com/drive/folders/test_folder',verifiedAt:at,verification:'drive_api_content_sha256',sentinel:{name:'codex-favorites-sentinel.txt',bytes:sentinel.length,sha256:sha(sentinel)}}));
 const mirrored=await mirrorFavoritesReport({...f,slotDirectory:r.slotDirectory,manifest});assert.equal(mirrored.status,'mirrored_locally');assert.equal(mirrored.cloudUploadVerified,false);
 assert.equal((await mirrorFavoritesReport({...f,slotDirectory:r.slotDirectory,manifest})).status,'already_mirrored');
 const target=path.join(drive,favoritesSlot(at).key);assert.deepEqual((await fs.readdir(target)).sort(),['manifest.json','report.json','report.txt']);
 await fs.writeFile(path.join(target,'report.txt'),'foreign slot data');assert.equal((await mirrorFavoritesReport({...f,slotDirectory:r.slotDirectory,manifest})).status,'slot_conflict');assert.equal(await fs.readFile(path.join(target,'report.txt'),'utf8'),'foreign slot data');
});
test('23:00 combines final report and two daily views; missing fresh close stays explicit',async t=>{
 const f=await setup(t),eod=Date.parse('2026-12-10T22:00:10Z'),source=fixture(eod),historic=fixture(at);historic.instruments[0].daily.lastPrice=105;historic.instruments[0].daily.valuePct=5;
 await fs.writeFile(path.join(f.privateDir,'favorites-observed.json'),JSON.stringify(source));
 await fs.writeFile(path.join(f.privateDir,'favorites-observed-history-2026-12-10.json'),JSON.stringify([historic]));
 await fs.writeFile(path.join(f.privateDir,'favorites-history-health.json'),JSON.stringify({sampleDay:'2026-12-10',samplingMinutes:30,maxBytes:FAVORITES_HISTORY_MAX_BYTES,at:eod,missingCoverage:true,historyStatus:'daily_history_size_limit',lastRecordedAt:at}));
 let sent=0;const r=await runFavoritesReview({...f,now:()=>eod,capture:async()=>({status:'panel_unavailable'}),send:async({report})=>{sent++;assert.equal(report.schedule.endOfDay,true);assert.equal(report.endOfDay.finalDaily.ETF[0].dailyPct,3);assert.equal(report.endOfDay.maximumObservedDaily.ETF[0].dailyPct,5);assert.equal(report.endOfDay.coverage.archiveMissingCoverage,true);assert.equal(report.inputEvidence.historyHealth.historyStatus,'daily_history_size_limit');return {status:'accepted_by_push_service',sent:1};},mirror:async()=>({status:'mount_unverified'})});
 assert.equal(sent,1);const text=await fs.readFile(path.join(r.slotDirectory,'report.txt'),'utf8');assert.match(text,/RIEPILOGO DI FINE GIORNATA/);assert.match(text,/Massimo osservato nel campione/);assert.match(text,/campioni semiorari/);assert.match(text,/daily_history_size_limit/);
});
test('outside window performs no filesystem work or send',async t=>{
 const f=await setup(t);const result=await runFavoritesReview({...f,now:()=>Date.parse('2026-12-10T04:30:00Z'),send:()=>{throw Error('unexpected');}});assert.equal(result.status,'outside_schedule');await assert.rejects(fs.stat(path.join(f.privateDir,'revisioni-preferiti')),{code:'ENOENT'});
});

test('history diagnostics recognize the 96 MiB bridge cap and preserve missing coverage',()=>{
 const slot=favoritesSlot(at),health={sampleDay:slot.day,samplingMinutes:30,maxBytes:96*1024*1024,at:at-1000,missingCoverage:true,retentionWarning:true,historyStatus:'daily_history_size_limit',lastRecordedAt:at-3600000};
 const current=favoritesHistoryHealth(health,slot,at);assert.equal(current.status,'current');assert.equal(current.missingCoverage,true);assert.equal(current.retentionWarning,true);
 assert.equal(favoritesHistoryHealth({...health,at:at-180000},slot,at).status,'stale');assert.equal(favoritesHistoryHealth({...health,sampleDay:'2026-12-09'},slot,at).status,'unverified');assert.equal(favoritesHistoryHealth(null,slot,at).missingCoverage,null);
});

test('new authentication failure blocks a still-fresh retained snapshot without refreshing its time',async t=>{
 const f=await setup(t);await fs.writeFile(path.join(f.privateDir,'favorites-source-health.json'),JSON.stringify({status:'blocked_auth',at:at+1000,observedAt:at+1000,stored:false,retainedLastValidSource:true}));
 const r=await runFavoritesReview({...f,now:()=>at+1000,capture:()=>{throw Error('must not capture login');},send:async()=>({status:'accepted_by_push_service'}),mirror:async()=>({status:'mount_unverified'})});
 assert.equal(r.reportStatus,'blocked');assert.equal(r.screenshot,'blocked_auth');const report=JSON.parse(await fs.readFile(path.join(r.slotDirectory,'report.json')));assert.equal(report.reason,'authentication_required');assert.equal(report.inputEvidence.capturedAt,at);assert.equal(report.rankings.ETF.length,0);
});
test('source-unavailable report names the safe cause without using retained membership',async t=>{
 const f=await setup(t);await fs.writeFile(path.join(f.privateDir,'favorites-source-health.json'),JSON.stringify({status:'source_unavailable',at:at+1000,observedAt:at+1000,stored:false,retainedLastValidSource:true,reason:'watchlist_get_http_500'}));
 const r=await runFavoritesReview({...f,preview:true,now:()=>at+1000});
 const report=JSON.parse(await fs.readFile(path.join(r.slotDirectory,'report.json')));
 assert.equal(report.reason,'source_unavailable');assert.equal(report.inputEvidence.sourceHealth.reason,'watchlist_get_http_500');
 assert.equal(report.rankings.ETF.length,0);
 assert.match(await fs.readFile(path.join(r.slotDirectory,'report.txt'),'utf8'),/Motivo indisponibilità fonte: watchlist_get_http_500/);
 assert.equal(favoritesSourceHealth({status:'source_unavailable',at:at+1000,observedAt:at+1000,reason:'https://private.invalid'},fixture(at),at+1000).reason,undefined);
});
test('old auth event cannot override newer verified source and available health never refreshes old data',async t=>{
 assert.equal(favoritesSourceHealth({status:'blocked_auth',observedAt:at-1000,at:at-1000},fixture(at),at).blocksCurrentSource,false);
 const f=await setup(t);await fs.writeFile(path.join(f.privateDir,'favorites-source-health.json'),JSON.stringify({status:'available',at:at+180000,observedAt:at}));
 const r=await runFavoritesReview({...f,preview:true,now:()=>at+180000});assert.equal(r.reportStatus,'blocked');const report=JSON.parse(await fs.readFile(path.join(r.slotDirectory,'report.json')));assert.equal(report.inputEvidence.capturedAt,at);assert.equal(report.reason,'favorites_membership_stale');
});

test('delivery receipt exists while the Drive mount is still waiting',async t=>{
 const fixture=await setup(t);
 let releaseMirror;
 const driveWait=new Promise(resolve=>{releaseMirror=resolve;});
 const result=runFavoritesReview({...fixture,now:()=>at,
  capture:async()=>({status:'panel_unavailable'}),
  mirror:()=>driveWait,
  send:async()=>({status:'accepted_by_push_service',sent:1,lastHttp:201})
 });
 const slot=favoritesSlot(at);
 const receiptFile=path.join(fixture.privateDir,'revisioni-preferiti',slot.key,'receipt.json');
 try {
  let early;
  for(let turn=0;turn<150&&!early;turn++){
   try{early=JSON.parse(await fs.readFile(receiptFile,'utf8'));}catch(error){if(error.code!=='ENOENT')throw error;}
   if(!early)await new Promise(resolve=>setTimeout(resolve,10));
  }
  assert.equal(early?.delivery.status,'accepted_by_push_service');
  assert.equal(early?.drive.status,'mirror_pending');
 } finally {
  releaseMirror({status:'mount_unverified'});
  await result;
 }
 const final=JSON.parse(await fs.readFile(receiptFile,'utf8'));
 assert.equal(final.drive.status,'mount_unverified');
 assert.equal(final.delivery.lastHttp,201);
});
