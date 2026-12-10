import {stableFilterReceipt,emptyStableContext} from '../autorun/stable-growth-filter.mjs';
import {WEEKLY_TREND_VERSION} from '../autorun/weekly-trend-evidence.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {archiveName} from '../autorun/portfolio-drive-mirror.mjs';
import {archivePortfolioBundle,loadVerifiedReportArchive,prepareReportDelivery,syncPortfolioReport} from '../autorun/portfolio-report-sync.mjs';
import {restoreReport,checkReportPart} from '../autorun/mobile/segnali/mobile/report-transfer.mjs';
const sha=x=>createHash('sha256').update(x).digest('hex');
function snapshot(asOf,id='current'){
 return {schemaVersion:1,id,generatedAt:asOf,source:{kind:'trade-republic-session',collectedAt:asOf-1000,portfolioComplete:true},
  positions:[{id:'IE0000000000',name:'Private fixture',quantity:12,marketValueEUR:1200}],cashEUR:0,rankings:[],reallocation:{byPosition:[]}};
}
async function fixture(t){
 const nativeDirectory=await fs.mkdtemp(path.join(os.tmpdir(),'report-sync-'));t.after(()=>fs.rm(nativeDirectory,{recursive:true,force:true}));
 const root=path.join(nativeDirectory,'push'),cache=path.join(root,'data/cache'),privateRoot=path.join(nativeDirectory,'mobile/private'),reports=path.join(privateRoot,'revisioni-portafoglio');
 await fs.mkdir(reports,{recursive:true});await fs.mkdir(cache,{recursive:true});
 const now=Date.now(),slotAt=now-now%1800000,asOf=now-10;
 const reportFile=path.join(reports,new Date(asOf).toISOString().replace(/:/g,'-')+'.txt');
 const text='TR Segnali · Revisione del portafoglio\n'+Array.from({length:2200},(_,i)=>'Posizione '+i+' '+sha('record'+i)).join('\n');
 await fs.writeFile(reportFile,text);await fs.writeFile(reportFile.replace(/\.txt$/,'.json'),JSON.stringify({asOf,slotAt,stableGrowthFilter:stableFilterReceipt(emptyStableContext(asOf))}));
 const sub={endpoint:'https://push.invalid/private-test',keys:{auth:'fixture-auth',p256dh:'fixture-key'}};
 await fs.writeFile(path.join(cache,'push-iscritti.json'),JSON.stringify([sub]));
 await fs.writeFile(path.join(cache,'push-segnali-target.json'),JSON.stringify({channel:'segnali',verifiedBy:'user_device_id',endpointHash:sha(sub.endpoint)}));
 await fs.writeFile(path.join(cache,'push-vapid.json'),'{}');
 return {nativeDirectory,root,cache,privateRoot,reports,now,slotAt,asOf,reportFile,text,snapshot:snapshot(asOf)};
}
test('complete current portfolio omits redundant archive while preserving report and bounded fragments',async t=>{
 const f=await fixture(t),archived=snapshot(f.asOf-3600000,'historical');
 const result=await archivePortfolioBundle({...f,previous:archived});
 assert.equal(result.bundle.snapshot.generatedAt,f.asOf);assert.equal(result.bundle.archivedSnapshot,null);
 assert.equal(result.bundle.stableGrowthFilter.version,WEEKLY_TREND_VERSION);
 assert.equal(result.bundle.stableGrowthFilter.currentProposalsFiltered,true);
 assert.equal(result.bundle.archive.status,'drive_pending');assert.equal(result.bundle.report.bytes,Buffer.byteLength(f.text));
 const wire=prepareReportDelivery(result.bundle,{now:f.now});assert.ok(wire.messages.length>2);
 for(const m of wire.messages){checkReportPart(m,f.now);assert.ok(Buffer.byteLength(JSON.stringify(m))<=3000);}
 assert.deepEqual(await restoreReport(wire.messages[0],wire.messages.map(m=>m.data)),result.bundle);
});
test('a partial current portfolio retains the complete dated archive',async t=>{
 const f=await fixture(t),archived=snapshot(f.asOf-3600000,'historical');
 f.snapshot.positions[0].quantity=null;
 const result=await archivePortfolioBundle({...f,previous:archived});
 assert.equal(result.bundle.snapshot?.source?.portfolioComplete,true);
 assert.equal(result.bundle.archivedSnapshot?.id,archived.id);
});
test('a verified passive panel with quantities omits redundant archive without claiming account completeness',async t=>{
 const f=await fixture(t),archived=snapshot(f.asOf-3600000,'historical');
 f.snapshot.source={...f.snapshot.source,portfolioComplete:false,method:'passive_visible_dom',
  scope:'brokerage_visible_panel',portfolioWidgetComplete:true};
 const result=await archivePortfolioBundle({...f,previous:archived});
 assert.equal(result.bundle.snapshot?.source?.portfolioComplete,false);
 assert.equal(result.bundle.snapshot?.source?.portfolioWidgetComplete,true);
 assert.equal(result.bundle.archivedSnapshot,null);
});
test('verified mirror archives immutable TXT plus companion JSON and detects tampering',async t=>{
 const f=await fixture(t),base=path.join(f.nativeDirectory,'Drive'),drive=path.join(base,'analisi portafoglio');await fs.mkdir(drive,{recursive:true});
 const sentinel={name:'2026-12-09 21-53 - Analisi portafoglio TR Segnali.txt',sha256:sha('fixture'),bytes:7};
 await fs.writeFile(path.join(drive,sentinel.name),'fixture');
 await fs.writeFile(path.join(f.privateRoot,'codex-drive-owner-verifica.json'),JSON.stringify({normalUser:true,verified:drive,examined:[{base,matching:true,sentinel:true}],sentinel}));
 await fs.copyFile(f.reportFile,path.join(drive,archiveName(f.slotAt)));
 const args={...f,archive:{status:'mirrored_locally',sha256:sha(f.text),bytes:Buffer.byteLength(f.text)}};
 const first=await archivePortfolioBundle(args);assert.equal(first.mirrorVerified,true);
 const dest=path.join(drive,archiveName(f.slotAt).replace(/\.txt$/,'.json'));
 assert.equal(sha(await fs.readFile(dest)),first.sha256);assert.deepEqual((await archivePortfolioBundle(args)).bundle,first.bundle);
 await fs.writeFile(dest,'tampered');await assert.rejects(archivePortfolioBundle(args),/diverso/);
});
test('verified historical manifest preserves archive and rejects wrong hash, traversal and expiry',async t=>{
 const f=await fixture(t),old=snapshot(f.asOf-3600000,'archived-known'),raw=JSON.stringify(old),file='revisioni-portafoglio/snapshot-archived-known.json';
 await fs.writeFile(path.join(f.privateRoot,file),raw);
 const config={schema:1,file,sha256:sha(raw),snapshotId:old.id,verifiedAt:f.asOf};
 const manifest=path.join(f.privateRoot,'report-sync-archive.json');await fs.writeFile(manifest,JSON.stringify(config));
 assert.deepEqual(await loadVerifiedReportArchive(f.nativeDirectory,f.asOf),old);
 const current=snapshot(f.asOf-3600000,'partial');current.positions[0].quantity=null;
 const archived=await archivePortfolioBundle({...f,snapshot:current});
 assert.equal(archived.bundle.snapshot,null);assert.deepEqual(archived.bundle.archivedSnapshot,old);
 assert.equal(archived.bundle.accountStatus,'fresh_portfolio_unavailable');
 for(const patch of [{sha256:'0'.repeat(64)},{file:'../snapshot-archived-known.json'},{snapshotId:'wrong'}]){
  await fs.writeFile(manifest,JSON.stringify({...config,...patch}));assert.equal(await loadVerifiedReportArchive(f.nativeDirectory,f.asOf),null);
 }
 await fs.writeFile(manifest,JSON.stringify(config));assert.equal(await loadVerifiedReportArchive(f.nativeDirectory,f.asOf+8*86400000),null);
});
test('delivery retries only unfinished parts, deduplicates accepted slot and never claims phone import',async t=>{
 const f=await fixture(t),calls=[];let fail=true;
 const sendPush=async(sub,m)=>{calls.push(m.index);if(m.index===1&&fail){fail=false;return {ok:false,status:503};}return {ok:true,status:201};};
 const first=await syncPortfolioReport({...f,sendPush});assert.equal(first.status,'partial');assert.equal(first.partsAccepted,1);assert.equal(first.deviceReceiptVerified,false);
 const rerunAt=Math.min(f.asOf+5000,f.slotAt+1799999);
 const second=await syncPortfolioReport({...f,asOf:rerunAt,sendPush});assert.equal(second.status,'accepted_by_push_service');assert.equal(second.asOf,f.asOf);assert.equal(calls.filter(i=>i===0).length,1);assert.equal(calls.filter(i=>i===1).length,2);
 const count=calls.length,third=await syncPortfolioReport({...f,sendPush});assert.equal(third.status,'already_sent');assert.equal(calls.length,count);assert.equal(third.deviceReceiptVerified,false);
});

test('legacy report stays immutable and cannot start a new current proposal delivery',async t=>{
 const f=await fixture(t);await fs.writeFile(f.reportFile.replace(/\.txt$/,'.json'),JSON.stringify({asOf:f.asOf,slotAt:f.slotAt}));
 const first=await archivePortfolioBundle(f),original=await fs.readFile(first.file);let calls=0;
 const result=await syncPortfolioReport({...f,sendPush:async()=>{calls++;return {ok:true,status:201};}});
 assert.equal(result.status,'legacy_report_archived_only');assert.equal(calls,0);assert.deepEqual(await fs.readFile(first.file),original);
 await fs.writeFile(path.join(f.privateRoot,'stable-growth-policy.json'),JSON.stringify({maxDrawdownPct:.5}));
 const second=await archivePortfolioBundle(f);assert.equal(second.sha256,first.sha256);assert.deepEqual(await fs.readFile(first.file),original);
});
