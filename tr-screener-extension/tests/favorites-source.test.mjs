import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {receiveFavoritesObserved,sanitizeFavoritesSnapshot,FAVORITES_LIMITS} from '../autorun/favorites-source.mjs';

const NOW=Date.parse('2026-12-09T15:00:00Z');
const owner={extensionId:'a'.repeat(32),tabId:4,frameId:0,origin:'https://app.traderepublic.com',documentId:'test-document'};
const sha=x=>createHash('sha256').update(x).digest('hex');
function snapshot(at=NOW){
 const isin='IE00B94QLR02';
 return {schema:1,kind:'favorites-observed-snapshot',source:'Trade Republic authenticated watchlist API v2',capturedAt:at,
 favoritesSource:{listId:'native-list',listName:'Preferiti',items:[isin],checkedAt:at,statusVerified:true,complete:true,authenticated:true,identityVerified:true,total:1,pages:1},
 coverage:{members:1,completeGlobalBrokerCatalog:false,sources:[{assetClass:'ETF',source:'Trade Republic ETF screener',received:1,declaredTotal:1,completeEndpoint:true,checkedAt:at}],freshDaily:1,staleDaily:0,missingDaily:0},
 instruments:[{isin,name:'Example ETF €',assetClass:'ETF',daily:{status:'fresh',valuePct:2,lastPrice:'102.000',previousClose:'100.000',lastPriceDecimal:'102.000',previousCloseDecimal:'100.000',tradeAt:at-1000,receivedAt:at,referenceReportedAt:at-2000,exchange:'LSX',currency:'EUR',isin,source:'Trade Republic ticker.last / ticker.pre',unit:'percent_price_return',referenceBasis:'previous-close field from the same ticker',currencyEvidence:[{source:'ticker.last',field:'currencyId',value:'EUR'}],reason:null},observations:[{time:at-1801000,price:'100.000',receivedAt:at-1800000,exchange:'LSX',currency:'EUR',source:'Trade Republic ticker.last',basis:'last_trade'},{time:at-1000,price:'102.000',receivedAt:at,exchange:'LSX',currency:'EUR',source:'Trade Republic ticker.last',basis:'last_trade'}]}]};
}
async function fixture(t){const root=await fs.mkdtemp(path.join(os.tmpdir(),'tr-favorites-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));return {root,base:path.join(root,'mobile','private')};}
function transaction(raw,{id='fav-'+randomUUID(),chunkSize=FAVORITES_LIMITS.chunkBytes,transportOwner=owner}={}){
 const bytes=Buffer.from(JSON.stringify(raw)),chunks=[];for(let i=0;i<bytes.length;i+=chunkSize)chunks.push(bytes.subarray(i,i+chunkSize));
 const begin={id,owner:transportOwner,phase:'begin',expectedBytes:bytes.length,expectedChunks:chunks.length,expectedRows:raw.instruments?.length||0,expectedMembers:raw.favoritesSource?.items?.length||0,sha256:sha(bytes)};
 return {id,begin,chunks:chunks.map((data,index)=>({id,owner:transportOwner,phase:'chunk',index,data:data.toString('base64')})),finish:{id,owner:transportOwner,phase:'finish',chunks:chunks.length}};
}
async function importSnapshot(root,raw,options={}){
 const tr=transaction(raw,options),responses=[];
 for(const message of [tr.begin,...tr.chunks,tr.finish]){const r=await receiveFavoritesObserved(message,root,{now:options.now||NOW+60000});responses.push(r);if(!r.ok)break;}
 return responses.at(-1);
}
const json=async file=>JSON.parse(await fs.readFile(file,'utf8'));

test('complete UTF-8 snapshot preserves original prices/times and compact history; no unknown secrets',async t=>{
 const f=await fixture(t),s=snapshot();s.token='secret';s.instruments[0].daily.authorization='secret';s.instruments[0].observations[0].unrelated={token:'secret'};
 const ack=await importSnapshot(f.root,s,{chunkSize:300});assert.equal(ack.ok,true);assert.equal(ack.stored,true);assert.equal(ack.omittedFields,3);
 const saved=await json(path.join(f.base,'favorites-observed.json'));assert.equal(JSON.stringify(saved).includes('secret'),false);
 assert.deepEqual(saved.instruments[0].daily,sanitizeFavoritesSnapshot(s,NOW).snapshot.instruments[0].daily);
 assert.deepEqual(saved.instruments[0].observations,sanitizeFavoritesSnapshot(s,NOW).snapshot.instruments[0].observations);
 const history=await json(path.join(f.base,'favorites-observed-history-2026-12-09.json'));assert.equal(history.length,1);assert.deepEqual(history[0].instruments[0].observations,[]);assert.equal(history[0].instruments[0].daily.tradeAt,NOW-1000);
});

test('incomplete/invalid imports never replace valid source, including duplicate or out of sequence chunks',async t=>{
 const f=await fixture(t);assert.equal((await importSnapshot(f.root,snapshot())).ok,true);
 const original=await fs.readFile(path.join(f.base,'favorites-observed.json'),'utf8'),tr=transaction(snapshot(NOW+1),{chunkSize:300});
 assert.equal((await receiveFavoritesObserved(tr.begin,f.root,{now:NOW+100})).ok,true);
 assert.equal((await receiveFavoritesObserved(tr.chunks[1],f.root,{now:NOW+100})).err,'invalid_chunk_sequence');
 assert.equal((await receiveFavoritesObserved(tr.chunks[0],f.root,{now:NOW+100})).ok,true);
 assert.equal((await receiveFavoritesObserved(tr.chunks[0],f.root,{now:NOW+100})).err,'invalid_chunk_sequence');
 assert.equal((await receiveFavoritesObserved(tr.finish,f.root,{now:NOW+100})).err,'incomplete_import');
 assert.equal(await fs.readFile(path.join(f.base,'favorites-observed.json'),'utf8'),original);
 const bad=snapshot(NOW+2);bad.favoritesSource.items.push('US0000000001');
 assert.equal((await importSnapshot(f.root,bad)).err,'invalid_import_manifest');
 assert.equal(await fs.readFile(path.join(f.base,'favorites-observed.json'),'utf8'),original);
});

test('transaction owner and safe identifiers prevent cross-tab chunk mixing and path input',async t=>{
 const f=await fixture(t),tr=transaction(snapshot());assert.equal((await receiveFavoritesObserved(tr.begin,f.root,{now:NOW})).ok,true);
 assert.equal((await receiveFavoritesObserved({...tr.chunks[0],owner:{...owner,tabId:99}},f.root,{now:NOW})).err,'transaction_owner_mismatch');
 assert.equal((await receiveFavoritesObserved({...tr.begin,id:'../arbitrary'},f.root,{now:NOW})).err,'invalid_transaction_id');
 assert.equal((await receiveFavoritesObserved({...tr.begin,id:'fav-'+randomUUID(),owner:{...owner,origin:'https://example.invalid'}},f.root,{now:NOW})).err,'invalid_transport_owner');
 assert.equal((await receiveFavoritesObserved(tr.chunks[0],f.root,{now:NOW})).ok,true);assert.equal((await receiveFavoritesObserved(tr.finish,f.root,{now:NOW})).ok,true);
});

test('limits reject oversize manifests and row omissions explicitly; stale/reordered snapshots retain newest source',async t=>{
 const f=await fixture(t),tr=transaction(snapshot());
 assert.equal((await receiveFavoritesObserved({...tr.begin,expectedBytes:FAVORITES_LIMITS.bytes+1},f.root,{now:NOW})).err,'invalid_import_manifest');
 assert.equal((await importSnapshot(f.root,snapshot(NOW+1000))).ok,true);
 assert.equal((await importSnapshot(f.root,snapshot())).stale,true);
 const duplicate=await importSnapshot(f.root,snapshot(NOW+1000));assert.equal(duplicate.ok,true);assert.equal(duplicate.duplicate,true);
 const conflict=snapshot(NOW+1000);conflict.instruments[0].name='changed';assert.equal((await importSnapshot(f.root,conflict)).err,'conflicting_snapshot_time');
 const changed=snapshot(NOW+2000);changed.favoritesSource.checkedAt=NOW;assert.equal((await importSnapshot(f.root,changed)).stale,true);
 assert.equal((await json(path.join(f.base,'favorites-observed.json'))).capturedAt,NOW+1000);
 assert.equal((await json(path.join(f.base,'favorites-observed-history-2026-12-09.json'))).length,1);
});

test('digest mismatch and incomplete membership leave final files untouched',async t=>{
 const f=await fixture(t),tr=transaction(snapshot());tr.begin.sha256='0'.repeat(64);
 for(const m of [tr.begin,...tr.chunks])assert.equal((await receiveFavoritesObserved(m,f.root,{now:NOW})).ok,true);
 assert.equal((await receiveFavoritesObserved(tr.finish,f.root,{now:NOW})).err,'import_digest_mismatch');
 await assert.rejects(fs.stat(path.join(f.base,'favorites-observed.json')),{code:'ENOENT'});
 const raw=snapshot();raw.favoritesSource.complete=false;assert.equal((await importSnapshot(f.root,raw)).err,'unverified_favorites');
});

test('overlapping imports publish one coherent newest source and retain the explicit half-hour sampled history',async t=>{
 const f=await fixture(t),a=transaction(snapshot()),b=transaction(snapshot(NOW+1000));
 const now=NOW+2000;
 for(const group of [[a.begin,b.begin],[...a.chunks,...b.chunks]]){const r=await Promise.all(group.map(m=>receiveFavoritesObserved(m,f.root,{now})));assert.ok(r.every(x=>x.ok));}
 const result=await Promise.all([a.finish,b.finish].map(m=>receiveFavoritesObserved(m,f.root,{now})));
 assert.ok(result.some(x=>x.ok));const latest=await json(path.join(f.base,'favorites-observed.json'));assert.equal(latest.capturedAt,NOW+1000);
 const history=await json(path.join(f.base,'favorites-observed-history-2026-12-09.json'));
 assert.equal(history.length,1);assert.ok(history.every(x=>x.instruments[0].daily.lastPrice==='102.000'));
});

test('journal recovery completes history-before-latest crash without duplicating history',async t=>{
 const f=await fixture(t),s=sanitizeFavoritesSnapshot(snapshot(),NOW).snapshot;
 await fs.mkdir(f.base,{recursive:true});await fs.writeFile(path.join(f.base,'.favorites-source-pending.json'),JSON.stringify({snapshot:s,sha256:sha(JSON.stringify(s))}));
 const tr=transaction(snapshot(NOW+1000));assert.equal((await receiveFavoritesObserved(tr.begin,f.root,{now:NOW+2000})).ok,true);
 assert.deepEqual(await json(path.join(f.base,'favorites-observed.json')),s);
 await assert.rejects(fs.stat(path.join(f.base,'.favorites-source-pending.json')),{code:'ENOENT'});
 assert.equal((await importSnapshot(f.root,s)).duplicate,true);
 assert.equal((await json(path.join(f.base,'favorites-observed-history-2026-12-09.json'))).length,1);
});

test('real child processes serialize storage and reclaim an abandoned writer without corrupting history',async t=>{
 const f=await fixture(t),a=transaction(snapshot()),b=transaction(snapshot(NOW+1000)),now=NOW+2000;
 for(const m of [a.begin,...a.chunks,b.begin,...b.chunks])assert.equal((await receiveFavoritesObserved(m,f.root,{now})).ok,true);
 const lock=path.join(f.base,'.favorites-source.lock');await fs.mkdir(lock);await fs.writeFile(path.join(lock,'owner.json'),JSON.stringify({pid:2147483646,token:'dead-owner'}));
 const moduleURL=new URL('../autorun/favorites-source.mjs',import.meta.url).href;
 const child=message=>new Promise((resolve,reject)=>{
  const code=`import {receiveFavoritesObserved} from ${JSON.stringify(moduleURL)};let b='';for await(const s of process.stdin)b+=s;const v=JSON.parse(b);console.log(JSON.stringify(await receiveFavoritesObserved(v.message,v.root,{now:v.now})));`;
  const p=spawn(process.execPath,['--input-type=module','-e',code],{stdio:['pipe','pipe','pipe']});let out='',error='';p.stdout.on('data',v=>out+=v);p.stderr.on('data',v=>error+=v);p.on('error',reject);p.on('exit',c=>c?reject(Error(error)):resolve(JSON.parse(out)));p.stdin.end(JSON.stringify({message,root:f.root,now}));
 });
 const result=await Promise.all([child(a.finish),child(b.finish)]);assert.ok(result.some(x=>x.ok));
 assert.equal((await json(path.join(f.base,'favorites-observed.json'))).capturedAt,NOW+1000);
 assert.equal((await json(path.join(f.base,'favorites-observed-history-2026-12-09.json'))).length,1);
 await assert.rejects(fs.stat(lock),{code:'ENOENT'});
});

test('Rome day boundary, seven-day retention and distinct list membership remain explicit',async t=>{
 const f=await fixture(t),at=Date.parse('2026-12-09T23:30:00Z');await fs.mkdir(f.base,{recursive:true});
 for(const d of ['2026-12-03','2026-12-04'])await fs.writeFile(path.join(f.base,'favorites-observed-history-'+d+'.json'),'[]');
 const ack=await importSnapshot(f.root,snapshot(at),{now:at+100});assert.equal(ack.ok,true,JSON.stringify(ack));
 await assert.rejects(fs.stat(path.join(f.base,'favorites-observed-history-2026-12-03.json')),{code:'ENOENT'});
 assert.ok(await fs.stat(path.join(f.base,'favorites-observed-history-2026-12-04.json')));
 const second=snapshot(at+1);second.favoritesSource.listId='other-native-list';assert.equal((await importSnapshot(f.root,second,{now:at+100})).ok,true);
 const h=await json(path.join(f.base,'favorites-observed-history-2026-12-10.json'));assert.deepEqual(h.map(x=>x.favoritesSource.listId),['native-list','other-native-list']);
});

test('data validation preserves missing evidence and non-ETF classes without inventing timestamps',()=>{
 const s=snapshot();s.instruments[0].assetClass='ETC';s.instruments[0].daily={status:'missing',valuePct:null,tradeAt:null,receivedAt:null,referenceReportedAt:null,lastPrice:null,previousClose:null,exchange:null,currency:null,source:null,reason:'Missing native evidence'};s.instruments[0].observations=[];
 assert.deepEqual(sanitizeFavoritesSnapshot(s,NOW).snapshot,s);
 const future=snapshot();future.instruments[0].daily.receivedAt=NOW+1;assert.throws(()=>sanitizeFavoritesSnapshot(future,NOW),/invalid_timestamp/);
 const duplicate=snapshot();duplicate.favoritesSource.items.push(duplicate.favoritesSource.items[0]);assert.throws(()=>sanitizeFavoritesSnapshot(duplicate,NOW),/invalid_membership/);
});

test('bounded history and failed diagnostics do not block or falsely roll back live source',async t=>{
 const f=await fixture(t);await fs.mkdir(f.base,{recursive:true});
 const file=await fs.open(path.join(f.base,'favorites-observed-history-2026-12-09.json'),'w');await file.truncate(FAVORITES_LIMITS.historyBytes);await file.close();
 await fs.mkdir(path.join(f.base,'favorites-source-health.json'));
 const receipt=await importSnapshot(f.root,snapshot());
 assert.equal(receipt.ok,true);assert.equal(receipt.stored,true);assert.equal(receipt.historyStatus,'daily_history_size_limit');assert.equal(receipt.missingCoverage,true);assert.equal(receipt.diagnosticsWarning,true);
 assert.equal((await json(path.join(f.base,'favorites-observed.json'))).capturedAt,NOW);
 assert.equal((await json(path.join(f.base,'favorites-history-health.json'))).missingCoverage,true);
});

test('late valid source fills an earlier half-hour sample without rewinding latest',async t=>{
 const f=await fixture(t),later=NOW+60000,earlier=NOW-60000;
 assert.equal((await importSnapshot(f.root,snapshot(later),{now:later+100})).stored,true);
 const old=await importSnapshot(f.root,snapshot(earlier),{now:later+100});assert.equal(old.ok,true);assert.equal(old.stale,true);assert.equal(old.historyStored,true);assert.equal(old.stored,false);
 const h=await json(path.join(f.base,'favorites-observed-history-2026-12-09.json'));assert.equal(h.length,2);
 assert.equal((await json(path.join(f.base,'favorites-observed.json'))).capturedAt,later);
});

test('authenticated blocked-auth status retains source and only a newer complete acquisition clears it',async t=>{
 const f=await fixture(t);assert.equal((await importSnapshot(f.root,snapshot())).ok,true);
 const status=at=>({id:'fav-'+randomUUID(),owner,phase:'status',status:'blocked_auth',observedAt:at});
 assert.equal((await receiveFavoritesObserved(status(NOW+2000),f.root,{now:NOW+3000})).statusStored,true);
 assert.equal((await json(path.join(f.base,'favorites-source-health.json'))).status,'blocked_auth');
 assert.equal((await json(path.join(f.base,'favorites-observed.json'))).capturedAt,NOW);
 assert.equal((await importSnapshot(f.root,snapshot(NOW+1000))).ok,true);
 assert.equal((await json(path.join(f.base,'favorites-source-health.json'))).status,'blocked_auth');
 assert.equal((await importSnapshot(f.root,snapshot(NOW+3000))).ok,true);
 assert.equal((await json(path.join(f.base,'favorites-source-health.json'))).status,'available');
 assert.equal((await receiveFavoritesObserved(status(NOW+2000),f.root,{now:NOW+4000})).statusStored,false);
});
test('unavailable-source health preserves only validated diagnostic codes',async t=>{
 const f=await fixture(t),status=(observedAt,reason)=>({id:'fav-'+randomUUID(),owner,phase:'status',status:'source_unavailable',observedAt,reason});
 assert.equal((await receiveFavoritesObserved(status(NOW,'watchlist_get_http_500'),f.root,{now:NOW+1000})).statusStored,true);
 assert.equal((await json(path.join(f.base,'favorites-source-health.json'))).reason,'watchlist_get_http_500');
 assert.equal((await receiveFavoritesObserved(status(NOW+1,'https://private.invalid/?token=secret'),f.root,{now:NOW+1000})).err,'invalid_source_reason');
 assert.equal((await receiveFavoritesObserved({...status(NOW+2,'source_error_unknown'),status:'blocked_auth'},f.root,{now:NOW+1000})).err,'invalid_source_reason');
 assert.equal((await json(path.join(f.base,'favorites-source-health.json'))).reason,'watchlist_get_http_500');
});

test('partial panel membership survives transport, ranks real price pairs and cannot authorize list writes',async t=>{
 const {buildFavoritesReport,planFavoritesUpdate,FAVORITES_PANEL_SOURCE}=await import('../autorun/favorites-observed.mjs');
 const f=await fixture(t),s=snapshot();
 s.source=FAVORITES_PANEL_SOURCE;s.sourcePath='/boards/test';
 Object.assign(s.favoritesSource,{listId:'panel-session1-0',complete:false,total:null,pages:null,
   identityBasis:'visible instrument identities in a labelled native Favorites panel'});
 assert.equal((await importSnapshot(f.root,s)).ok,true);
 const current=await json(path.join(f.base,'favorites-observed.json'));
 const history=await json(path.join(f.base,'favorites-observed-history-2026-12-09.json'));
 assert.equal(history[0].sourcePath,'/boards/test');
 const report=buildFavoritesReport({snapshot:current,history,asOf:NOW});
 assert.equal(report.rankings.ETF.length,1);assert.equal(report.rankings.ETF[0].returnPct,2);
 assert.equal(report.coverage.membershipScope,'visible_verified_sample');assert.equal(report.coverage.totalFavorites,null);
 assert.equal(report.status,'partial');assert.equal(report.coverage.completeFavoriteCoverage,false);
 assert.equal(planFavoritesUpdate({snapshot:current}).status,'blocked');
 for(const change of [{listName:'Portfolio'},{authenticated:false},{complete:true},{total:1},{listId:'native-list'}]){
  const other=structuredClone(s);Object.assign(other.favoritesSource,change);
  assert.throws(()=>sanitizeFavoritesSnapshot(other,NOW));assert.equal(buildFavoritesReport({snapshot:other,asOf:NOW}).status,'blocked');
 }
 const wrongBoard=structuredClone(s);wrongBoard.sourcePath='/login';
 assert.throws(()=>sanitizeFavoritesSnapshot(wrongBoard,NOW));
});
