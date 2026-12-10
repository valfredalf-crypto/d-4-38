/** Private, bounded transport for observed broker favorites. Never submits orders. */
import fs from 'node:fs/promises';
import path from 'node:path';
import {visibleFavoritesSample} from './favorites-observed.mjs';
import {createHash, randomUUID} from 'node:crypto';

export const FAVORITES_LIMITS = Object.freeze({bytes:24*1024*1024, frameBytes:750000, chunkBytes:540000, rows:50000, ttl:15*60000, historyBytes:96*1024*1024, historySamplingMinutes:30});
const SOURCE='Trade Republic authenticated watchlist API v2';
const DAILY_SOURCE='Trade Republic ticker.last / ticker.pre';
const ISIN=/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/;
const ID=/^fav-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const HASH=/^[a-f0-9]{64}$/;
const DAY=/^favorites-observed-history-(\d{4}-\d{2}-\d{2})\.json$/;
const SOURCE_REASON=/^(?:source_error_unknown|native_connection_unavailable|network_request_failed|favorites_list_unidentified|ambiguous_favorites_lists|list_response_unverified|pagination_unverified|pagination_loop|membership_count_mismatch|membership_identity_unreadable|duplicate_member|session_changed|watchlist_(?:get|post|delete)_http_[1-5]\d\d)$/;
export const sourceFailureReason=value=>typeof value==='string'&&value.length<=64&&SOURCE_REASON.test(value)?value:null;
const hash=s=>createHash('sha256').update(s).digest('hex');
const err=code=>{throw new Error(code);};
const object=x=>x!==null && typeof x==='object' && !Array.isArray(x);
const own=(o,k)=>Object.hasOwn(o,k);
const time=(x,max)=>Number.isSafeInteger(x) && x>1e12 && x<=max;
const int=(x,max=FAVORITES_LIMITS.rows)=>Number.isSafeInteger(x) && x>=0 && x<=max;
function string(x,max,nullable=false){if(nullable && x===null)return null;if(typeof x!=='string'||x.length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(x))err('invalid_string');return x;}
function day(at){return new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Rome',year:'numeric',month:'2-digit',day:'2-digit'}).format(at);}
function keep(o,keys,clean){
  if(!object(o))err('invalid_object');
  const out={};for(const k of keys)if(own(o,k))out[k]=o[k];
  clean.omittedFields+=Object.keys(o).filter(k=>!keys.includes(k)).length;return out;
}
function optionalStrings(o,fields,max){for(const k of fields)if(own(o,k))o[k]=string(o[k],max,true);}
function optionalCounts(o,fields){for(const k of fields)if(own(o,k)&&o[k]!==null&&!int(o[k],1e9))err('invalid_count');}
function optionalTimes(o,fields,max){for(const k of fields)if(own(o,k)&&o[k]!==null&&!time(o[k],max))err('invalid_timestamp');}
function optionalBooleans(o,fields){for(const k of fields)if(own(o,k)&&typeof o[k]!=='boolean')err('invalid_boolean');}
function evidence(raw,isin,capturedAt,clean){
  if(raw==null)return null;
  const o=keep(raw,['status','valuePct','lastPrice','previousClose','lastPriceDecimal','previousCloseDecimal','tradeAt','receivedAt','referenceReportedAt','exchange','currency','isin','source','unit','referenceBasis','currencyEvidence','reason'],clean);
  optionalStrings(o,['status','exchange','currency','isin','source','unit'],100);
  optionalStrings(o,['referenceBasis','reason'],600);
  optionalTimes(o,['tradeAt','receivedAt','referenceReportedAt'],capturedAt);
  if(o.isin!=null && o.isin!==isin)err('daily_identity_mismatch');
  if(o.source!=null && o.source!==DAILY_SOURCE)err('daily_source_mismatch');
  for(const k of ['lastPrice','previousClose','lastPriceDecimal','previousCloseDecimal'])if(own(o,k)&&o[k]!==null){
    const v=o[k];if(!['number','string'].includes(typeof v)||typeof v==='string' && (v.length>80||!/^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(v))||!Number.isFinite(Number(v))||!(Number(v)>0))err('invalid_price');
  }
  if(o.valuePct!=null && (typeof o.valuePct!=='number'||!Number.isFinite(o.valuePct)))err('invalid_daily_percentage');
  if(o.tradeAt!=null && o.receivedAt!=null && o.tradeAt>o.receivedAt || o.referenceReportedAt!=null && o.receivedAt!=null && o.referenceReportedAt>o.receivedAt)err('daily_time_order');
  if(own(o,'currencyEvidence')){
    if(!Array.isArray(o.currencyEvidence)||o.currencyEvidence.length>40)err('invalid_currency_evidence');
    o.currencyEvidence=o.currencyEvidence.map(v=>{const f=keep(v,['source','field','value'],clean);for(const k of Object.keys(f))f[k]=string(f[k],100);return f;});
  }
  return o;
}
function coverage(raw,capturedAt,clean){
  if(raw==null)return {};
  const o=keep(raw,['completeGlobalBrokerCatalog','catalogComplete','sources','errors','catalogCheckedAt','members','freshDaily','staleDaily','missingDaily','priceBasis'],clean);
  optionalBooleans(o,['completeGlobalBrokerCatalog','catalogComplete']);optionalTimes(o,['catalogCheckedAt'],capturedAt);
  optionalCounts(o,['members','freshDaily','staleDaily','missingDaily']);optionalStrings(o,['priceBasis'],500);
  if(own(o,'errors')){if(!Array.isArray(o.errors)||o.errors.length>FAVORITES_LIMITS.rows)err('invalid_coverage_errors');o.errors=o.errors.map(x=>string(x,600));}
  if(own(o,'sources')){
    if(!Array.isArray(o.sources)||o.sources.length>100)err('invalid_coverage_sources');
    o.sources=o.sources.map(v=>{
      const s=keep(v,['assetClass','source','received','completeEndpoint','brokerCatalogTotal','checkedAt','declaredTotal','from','declaredCount','retrievedAt','error','quoteAndHistoryScope','dailyEvidence'],clean);
      optionalStrings(s,['assetClass','source','from','error','quoteAndHistoryScope','dailyEvidence'],600);
      optionalCounts(s,['received','brokerCatalogTotal','declaredTotal','declaredCount']);optionalTimes(s,['checkedAt','retrievedAt'],capturedAt);optionalBooleans(s,['completeEndpoint']);return s;
    });
  }
  return o;
}
function importStatus(raw,capturedAt,clean){
  const o=keep(raw,['startedAt','finishedAt','at','listId','rule','scanned','planned','added','removed','missing','uncertain','errors','complete','scanComplete','coverage','error'],clean);
  optionalTimes(o,['startedAt','finishedAt','at'],capturedAt);optionalStrings(o,['listId','rule','error'],600);
  optionalCounts(o,['scanned','planned','added','removed','missing','uncertain']);optionalBooleans(o,['complete','scanComplete']);
  if(own(o,'coverage'))o.coverage=coverage(o.coverage,capturedAt,clean);
  if(own(o,'errors')){if(!Array.isArray(o.errors)||o.errors.length>FAVORITES_LIMITS.rows)err('invalid_import_errors');o.errors=o.errors.map(v=>{const e=keep(v,['isin','error'],clean);if(e.isin!=null&&!ISIN.test(e.isin))err('invalid_error_isin');e.error=string(e.error,600);return e;});}
  return o;
}

/** Whitelist only; timestamps and original decimal prices are never rewritten. */
export function sanitizeFavoritesSnapshot(raw,now=Date.now()){
  const clean={omittedFields:0};
  const top=keep(raw,['schema','kind','source','sourcePath','capturedAt','favoritesSource','coverage','instruments','importStatus'],clean);
  const partial=visibleFavoritesSample(top);
  if(top.schema!==1||top.kind!=='favorites-observed-snapshot'||(!partial&&top.source!==SOURCE)||!time(top.capturedAt,now))err('invalid_snapshot');
  if(now-top.capturedAt>FAVORITES_LIMITS.ttl)err('snapshot_import_expired');
  const f=keep(top.favoritesSource,['listId','listName','items','checkedAt','statusVerified','complete','identityVerified','authenticated','total','pages','identityBasis'],clean);
  f.listId=string(f.listId,200);f.listName=string(f.listName,200);if(!f.listId||!f.listName)err('missing_list_identity');
  if(f.statusVerified!==true||(!partial&&f.complete!==true)||f.authenticated===false||!time(f.checkedAt,top.capturedAt))err('unverified_favorites');
  optionalBooleans(f,['identityVerified','authenticated']);optionalStrings(f,['identityBasis'],600);optionalCounts(f,['total','pages']);
  if(!/^\s*(preferiti|favou?rites?)\s*$/i.test(f.listName)&&f.identityVerified!==true)err('unverified_list_identity');
  if(!Array.isArray(f.items)||f.items.length>FAVORITES_LIMITS.rows||f.items.some(i=>typeof i!=='string'||!ISIN.test(i))||new Set(f.items).size!==f.items.length)err('invalid_membership');
  if(f.total!=null && f.total!==f.items.length)err('incomplete_membership');
  if(!Array.isArray(top.instruments)||top.instruments.length>FAVORITES_LIMITS.rows||top.instruments.length!==f.items.length)err('incomplete_instruments');
  const members=new Set(f.items),seen=new Set();
  const instruments=top.instruments.map(rawRow=>{
    const row=keep(rawRow,['isin','name','assetClass','daily','observations'],clean);
    if(!members.has(row.isin)||seen.has(row.isin))err('instrument_membership_mismatch');seen.add(row.isin);
    row.name=string(row.name,500);if(!['ETF','stock','crypto','unknown','ETC','ETN','CERTIFICATE','DERIVATIVE'].includes(row.assetClass))err('invalid_asset_class');
    row.daily=evidence(row.daily,row.isin,top.capturedAt,clean);
    if(!Array.isArray(row.observations)||row.observations.length>50000)err('invalid_observations');
    row.observations=row.observations.map(v=>{
      const p=keep(v,['time','price','receivedAt','exchange','currency','source','basis','isin','sessionDate'],clean);
      if(!time(p.time,top.capturedAt)||!time(p.receivedAt,top.capturedAt)||p.time>p.receivedAt||p.source!=='Trade Republic ticker.last'||p.basis!=='last_trade')err('invalid_observation_provenance');
      if(!['number','string'].includes(typeof p.price)||typeof p.price==='string'&&(p.price.length>80||!/^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(p.price))||!Number.isFinite(Number(p.price))||!(Number(p.price)>0))err('invalid_observation_price');
      p.exchange=string(p.exchange,100);p.currency=string(p.currency,3);if(!p.exchange||!/^[A-Z]{3}$/.test(p.currency))err('invalid_observation_unit');
      if(own(p,'isin')&&p.isin!==row.isin)err('observation_identity_mismatch');
      if(own(p,'sessionDate')&&(typeof p.sessionDate!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(p.sessionDate)))err('invalid_session_date');
      return p;
    });
    return row;
  });
  const snapshot={schema:1,kind:top.kind,source:top.source,capturedAt:top.capturedAt,favoritesSource:f,coverage:coverage(top.coverage,top.capturedAt,clean),instruments};
  if(typeof top.sourcePath==='string' && /^\/(?:boards|watchlists?)\/[A-Za-z0-9_-]{1,128}\/?$/.test(top.sourcePath)) snapshot.sourcePath=top.sourcePath;
  if(top.importStatus!=null)snapshot.importStatus=importStatus(top.importStatus,top.capturedAt,clean);
  return {snapshot,...clean};
}
function ownerKey(owner){
  if(!object(owner)||owner.origin!=='https://app.traderepublic.com'||owner.frameId!==0||!int(owner.tabId,2**31-1)||typeof owner.extensionId!=='string'||! /^[a-p]{32}$/.test(owner.extensionId))err('invalid_transport_owner');
  const documentId=string(owner.documentId,200);if(!documentId)err('invalid_transport_owner');
  return hash(JSON.stringify([owner.extensionId,owner.tabId,owner.frameId,owner.origin,documentId]));
}
async function readJSON(file,fallback){try{return JSON.parse(await fs.readFile(file,'utf8'));}catch(e){if(e.code==='ENOENT')return fallback;throw e;}}
async function atomic(file,data,raw=false){
  const temp=file+'.'+process.pid+'.'+randomUUID()+'.tmp';let handle;
  try{handle=await fs.open(temp,'wx',0o600);await handle.writeFile(raw?data:JSON.stringify(data));await handle.sync();await handle.close();handle=null;await fs.rename(temp,file);}
  finally{if(handle)await handle.close();await fs.rm(temp,{force:true}).catch(()=>{});}
}
async function withLock(base,run){
  await fs.mkdir(base,{recursive:true,mode:0o700});
  const lock=path.join(base,'.favorites-source.lock'),started=Date.now(),token=randomUUID();
  while(true){
    try{
      await fs.mkdir(lock,{mode:0o700});
      try{await atomic(path.join(lock,'owner.json'),{pid:process.pid,token});}
      catch(e){await fs.rm(lock,{recursive:true,force:true});throw e;}
      break;
    }
    catch(e){
      if(e.code!=='EEXIST')throw e;
      // Only one process may reclaim an abandoned lock. It rechecks its owner
      // after claiming the reaper, so a second waiter cannot rename a NEW lock
      // based on an earlier observation of a dead writer.
      const reclaim=path.join(base,'.favorites-source-reclaim');let claimed=false,reclaimed=false;
      try{
        await fs.mkdir(reclaim,{mode:0o700});claimed=true;
        const state=await readJSON(path.join(lock,'owner.json'),null);let dead=false;
        if(state?.pid){try{process.kill(state.pid,0);}catch(x){dead=x.code==='ESRCH';}}
        const stat=await fs.stat(lock).catch(()=>null);
        if(stat && (dead || !state&&Date.now()-stat.mtimeMs>60000)){
          const retired=lock+'.retired-'+token;await fs.rename(lock,retired);
          await fs.rm(retired,{recursive:true,force:true});reclaimed=true;
        }
      }catch(x){if(!['ENOENT','EEXIST','ENOTEMPTY'].includes(x.code))throw x;}
      finally{if(claimed)await fs.rm(reclaim,{recursive:true,force:true});}
      if(reclaimed)continue;
      if(Date.now()-started>10000)err('favorites_storage_busy');
      await new Promise(resolve=>setTimeout(resolve,30));
    }
  }
  try{return await run();}finally{const state=await readJSON(path.join(lock,'owner.json'),null);if(state?.token===token)await fs.rm(lock,{recursive:true,force:true});}
}
function compact(snapshot){return {schema:1,kind:snapshot.kind,source:snapshot.source,sourcePath:snapshot.sourcePath,capturedAt:snapshot.capturedAt,favoritesSource:snapshot.favoritesSource,instruments:snapshot.instruments.map(({isin,name,assetClass,daily})=>({isin,name,assetClass,daily,observations:[]}))};}
async function archiveSample(base,snapshot){
  const sampledDay=day(snapshot.capturedAt),slot=Math.floor(snapshot.capturedAt/(30*60000));
  const historyFile=path.join(base,'favorites-observed-history-'+sampledDay+'.json');
  const indexFile=path.join(base,'.favorites-history-index-'+sampledDay+'.json');
  const index=await readJSON(indexFile,{slots:[]});
  if(!Array.isArray(index.slots))err('invalid_history_index');
  const existing=index.slots.find(x=>x.slot===slot&&x.listId===snapshot.favoritesSource.listId);
  if(existing)return {historyStored:false,historyStatus:'half_hour_slot_already_sampled',samplingMinutes:30};
  if(!snapshot.instruments.some(x=>x.daily?.source===DAILY_SOURCE&&x.daily.isin===x.isin&&x.daily.unit==='percent_price_return'&&
    Number.isFinite(x.daily.valuePct)&&time(x.daily.tradeAt,snapshot.capturedAt)&&snapshot.capturedAt-x.daily.tradeAt<=120000))
    return {historyStored:false,historyStatus:'awaiting_native_daily_sample',samplingMinutes:30,missingCoverage:true};
  const stat=await fs.stat(historyFile).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
  const sample=compact(snapshot),body=JSON.stringify(sample),size=Buffer.byteLength(body);
  if((stat?.size||2)+size+1>FAVORITES_LIMITS.historyBytes)return {historyStored:false,historyStatus:'daily_history_size_limit',samplingMinutes:30,missingCoverage:true};
  const raw=stat?await fs.readFile(historyFile,'utf8'):'[]',history=JSON.parse(raw);
  if(!Array.isArray(history))err('invalid_private_history');
  // Rebuild the small index after an interrupted history-before-index commit.
  const slots=history.map(x=>({slot:Math.floor(x.capturedAt/(30*60000)),listId:x.favoritesSource.listId,capturedAt:x.capturedAt}));
  const prior=slots.find(x=>x.slot===slot&&x.listId===snapshot.favoritesSource.listId);
  if(!prior){
    const text=raw.trimEnd();if(!text.endsWith(']'))err('invalid_private_history');
    await atomic(historyFile,text.slice(0,-1)+(history.length?',':'')+body+']',true);
    slots.push({slot,listId:snapshot.favoritesSource.listId,capturedAt:snapshot.capturedAt});
  }
  await atomic(indexFile,{slots});
  return {historyStored:!prior,historyStatus:prior?'half_hour_slot_already_sampled':'half_hour_sample_recorded',samplingMinutes:30};
}
async function publish(base,snapshot){
  const file=path.join(base,'favorites-observed.json'),prior=await readJSON(file,null);
  const digest=hash(JSON.stringify(snapshot));
  if(prior&&snapshot.capturedAt===prior.capturedAt&&hash(JSON.stringify(prior))!==digest)err('conflicting_snapshot_time');
  const stale=prior&&(snapshot.capturedAt<prior.capturedAt||snapshot.favoritesSource.checkedAt<prior.favoritesSource.checkedAt);
  const duplicate=prior&&snapshot.capturedAt===prior.capturedAt;
  // Valid late arrivals may fill an empty historical sample slot, but cannot
  // replace the current complete membership or freshness timestamps.
  let archival;
  try{archival=await archiveSample(base,snapshot);}
  catch{archival={historyStored:false,historyStatus:'history_write_failed',samplingMinutes:30,missingCoverage:true};}
  if(!stale&&!duplicate)await atomic(file,snapshot);
  const result={stored:!stale&&!duplicate,duplicate:!!duplicate,stale:!!stale,...archival};
  // After publication, ancillary failures cannot falsely report rollback.
  const earliest=day(snapshot.capturedAt-6*86400000);
  try{
    for(const name of await fs.readdir(base)){
      const match=DAY.exec(name)||/^\.favorites-history-index-(\d{4}-\d{2}-\d{2})\.json$/.exec(name);
      if(match&&match[1]<earliest)await fs.rm(path.join(base,name),{force:true});
    }
  }catch{result.retentionWarning=true;}
  try{
    const healthFile=path.join(base,'favorites-history-health.json'),previous=await readJSON(healthFile,{});
    await atomic(healthFile,{...result,at:Date.now(),sampleDay:day(snapshot.capturedAt),maxBytes:FAVORITES_LIMITS.historyBytes,
      missingCoverage:archival.missingCoverage===true||previous.sampleDay===day(snapshot.capturedAt)&&previous.missingCoverage===true,
      lastRecordedAt:archival.historyStored?snapshot.capturedAt:previous.lastRecordedAt||null,
      peakDefinition:'Maximum observed in retained half-hour samples, not the full intraday maximum'});
  }catch{result.diagnosticsWarning=true;}
  return result;
}
async function recover(base){
  const file=path.join(base,'.favorites-source-pending.json'),journal=await readJSON(file,null);if(!journal)return;
  if(!object(journal.snapshot)||hash(JSON.stringify(journal.snapshot))!==journal.sha256)err('invalid_private_journal');
  await publish(base,journal.snapshot);await fs.rm(file,{force:true});
}
async function cleanStaging(base,now){
  for(const name of await fs.readdir(base)){
    if(!/^fav-[a-f0-9-]{36}$/.test(name))continue;
    const target=path.join(base,name),stat=await fs.stat(target),manifest=await readJSON(path.join(target,'manifest.json'),null);
    if(now-(manifest?.createdAt||stat.mtimeMs)>FAVORITES_LIMITS.ttl)await fs.rm(target,{recursive:true,force:true});
  }
}

/** Called once per native message; a process lock covers every read-modify-write. */
export async function receiveFavoritesObserved(input,root,{now=Date.now()}={}){
  const base=path.join(root,'mobile','private');
  try{return await withLock(base,async()=>{
    await recover(base);
    if(!object(input)||!ID.test(input.id||''))err('invalid_transaction_id');
    if(Buffer.byteLength(JSON.stringify(input))>FAVORITES_LIMITS.frameBytes)err('favorites_frame_too_large');
    const owner=ownerKey(input.owner),staging=path.join(base,'.favorites-source-staging');
    if(input.phase==='status'){
      if(!['blocked_auth','source_unavailable'].includes(input.status)||!time(input.observedAt,now)||now-input.observedAt>FAVORITES_LIMITS.ttl)err('invalid_source_status');
      if(input.status==='blocked_auth'&&own(input,'reason')||own(input,'reason')&&!sourceFailureReason(input.reason))err('invalid_source_reason');
      const file=path.join(base,'favorites-source-health.json'),previous=await readJSON(file,{});
      if(previous.observedAt>input.observedAt)return {ok:true,stored:false,statusStored:false,stale:true};
      await atomic(file,{status:input.status,at:now,observedAt:input.observedAt,stored:false,retainedLastValidSource:true,
        ...(input.status==='source_unavailable'&&sourceFailureReason(input.reason)?{reason:input.reason}:{})});
      return {ok:true,stored:false,statusStored:true,status:input.status,observedAt:input.observedAt,retainedLastValidSource:true};
    }
    await fs.mkdir(staging,{recursive:true,mode:0o700});await cleanStaging(staging,now);
    const folder=path.join(staging,input.id),manifestFile=path.join(folder,'manifest.json');
    if(input.phase==='begin'){
      if(!int(input.expectedBytes,FAVORITES_LIMITS.bytes)||input.expectedBytes<2||!int(input.expectedRows)||!int(input.expectedMembers)||input.expectedRows!==input.expectedMembers||!int(input.expectedChunks,1000)||input.expectedChunks<1||!HASH.test(input.sha256||''))err('invalid_import_manifest');
      await fs.mkdir(folder,{mode:0o700});
      await atomic(manifestFile,{id:input.id,owner,createdAt:now,expectedBytes:input.expectedBytes,expectedRows:input.expectedRows,expectedMembers:input.expectedMembers,expectedChunks:input.expectedChunks,sha256:input.sha256,nextIndex:0,bytes:0});
      return {ok:true,id:input.id,phase:'begin'};
    }
    const m=await readJSON(manifestFile,null);
    if(!m||m.owner!==owner)err('transaction_owner_mismatch');
    if(now-m.createdAt>FAVORITES_LIMITS.ttl)err('transaction_expired');
    if(input.phase==='abort'){await fs.rm(folder,{recursive:true,force:true});return {ok:true,id:input.id,phase:'abort'};}
    if(input.phase==='chunk'){
      if(!int(input.index,999)||input.index!==m.nextIndex||input.index>=m.expectedChunks||typeof input.data!=='string'||! /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(input.data))err('invalid_chunk_sequence');
      const chunk=Buffer.from(input.data,'base64');
      if(!chunk.length||chunk.length>FAVORITES_LIMITS.chunkBytes||m.bytes+chunk.length>m.expectedBytes)err('invalid_chunk_size');
      await fs.writeFile(path.join(folder,String(input.index).padStart(4,'0')+'.bin'),chunk,{flag:'wx',mode:0o600});
      m.nextIndex++;m.bytes+=chunk.length;await atomic(manifestFile,m);
      return {ok:true,id:input.id,phase:'chunk',index:input.index,bytes:m.bytes};
    }
    if(input.phase!=='finish'||input.chunks!==m.expectedChunks||m.nextIndex!==m.expectedChunks||m.bytes!==m.expectedBytes)err('incomplete_import');
    const chunks=[];
    for(let i=0;i<m.expectedChunks;i++)chunks.push(await fs.readFile(path.join(folder,String(i).padStart(4,'0')+'.bin')));
    const bytes=Buffer.concat(chunks);if(bytes.length!==m.expectedBytes||hash(bytes)!==m.sha256)err('import_digest_mismatch');
    // TextDecoder fatal mode rejects malformed UTF-8 rather than replacing original evidence.
    const raw=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
    const {snapshot,omittedFields}=sanitizeFavoritesSnapshot(raw,now);
    if(snapshot.instruments.length!==m.expectedRows||snapshot.favoritesSource.items.length!==m.expectedMembers)err('import_totals_mismatch');
    const prior=await readJSON(path.join(base,'favorites-observed.json'),null);
    if(prior&&snapshot.capturedAt===prior.capturedAt&&hash(JSON.stringify(prior))!==hash(JSON.stringify(snapshot)))err('conflicting_snapshot_time');
    const pending=path.join(base,'.favorites-source-pending.json');
    await atomic(pending,{snapshot,sha256:hash(JSON.stringify(snapshot))});
    const result=await publish(base,snapshot);
    try{await fs.rm(pending,{force:true});await fs.rm(folder,{recursive:true,force:true});}catch{result.cleanupWarning=true;}
    const receipt={ok:true,...result,id:input.id,phase:'finish',capturedAt:snapshot.capturedAt,instruments:snapshot.instruments.length,members:snapshot.favoritesSource.items.length,bytes:m.bytes,omittedFields};
    try{
      const healthFile=path.join(base,'favorites-source-health.json'),previous=await readJSON(healthFile,{});
      if(!(previous.observedAt>snapshot.capturedAt))await atomic(healthFile,{...receipt,status:'available',at:now,observedAt:snapshot.capturedAt,listId:snapshot.favoritesSource.listId,receivedAt:now});
    }catch{receipt.diagnosticsWarning=true;}return receipt;
  });}catch(e){
    const code=/^[a-z_]+$/.test(String(e?.message))?e.message:e?.code==='EEXIST'?'duplicate_transaction_or_chunk':'favorites_import_failed';
    // Error diagnostics contain no source payload, account data, paths or arbitrary exception text.
    await fs.mkdir(base,{recursive:true,mode:0o700}).catch(()=>{});
    await atomic(path.join(base,'favorites-source-error.json'),{ok:false,code,at:now,retainedLastValidSource:true}).catch(()=>{});
    return {ok:false,err:code,retainedLastValidSource:true};
  }
}
