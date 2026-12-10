import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {retainNativeIntraday,saveNativeIntradayCaptures} from '../autorun/stable-intraday-retention.mjs';

const start=1796797800000,step=600000,isin='DE0007164600';
function capture(at=start+3*step){return {isin,exchange:'TIB',currency:'EUR',requestId:isin+'.TIB',receivedAt:at,
  identity:{isin,listings:[{slug:'TIB',active:true,currencyId:'EUR'}]},
  chart:{resolution:step,lastAggregateEndTime:start+2*step,expectedClosingTime:1796857200000,
    aggregates:[{time:start,open:'191.54',high:'192.0',low:'191.54',close:'191.94'},
      {time:start+step,open:'191.94',high:'191.94',low:'191.94',close:'191.94'},
      {time:start+2*step,open:'191.94',high:'192.2',low:'191.94',close:'192.1'}]}};}
test('preserves actual ten-minute candles and never certifies a calendar or creates five-minute bars',()=>{
  const row=retainNativeIntraday(null,capture());
  assert.equal(row.cadenceMs,600000);assert.equal(row.bars.length,2);
  assert.equal(row.bars[0].high,192);assert.equal(row.bars[0].low,191.54);
  assert.equal(row.calendarStatus,'unverified');assert.equal(row.status,'observations_only_not_stability_verified');
  assert.equal(row.retentionHours,72);
  assert.equal(row.receipts[0].rawSha256.length,64);assert.equal(row.bars.at(-1).endAt,start+2*step);
});
test('rejects identity, venue and currency mismatch and inactive listings',()=>{
  for(const change of [{isin:'US0378331005'},{exchange:'LSX'},{currency:'USD'},{requestId:isin+'.LSX'},
    {identity:{isin,listings:[{slug:'TIB',active:false,currencyId:'EUR'}]}},
    {chart:{...capture().chart,currencyId:'USD'}}])assert.throws(()=>retainNativeIntraday(null,{...capture(),...change}));
});
test('rejects malformed, unordered or future candles without partially updating earlier state',()=>{
  const original=retainNativeIntraday(null,capture()),saved=JSON.stringify(original);
  for(const aggregates of [capture().chart.aggregates.toReversed(),[{time:start,open:2,high:1,low:1,close:2}],
    [{time:start+100*step,open:2,high:2,low:2,close:2}]])assert.throws(()=>retainNativeIntraday(original,{...capture(),chart:{...capture().chart,aggregates}}));
  assert.equal(JSON.stringify(original),saved);
});
test('completed-bar corrections are recorded as revisions and never suppressed',()=>{
  const old=retainNativeIntraday(null,capture()),next=capture();next.chart.aggregates[0].close='191.9';
  const row=retainNativeIntraday(old,next);assert.equal(row.receipts.at(-1).revisedBars,1);
  assert.equal(row.bars[0].close,191.9);assert.equal(old.bars[0].close,191.94);
});
test('72-hour retention keeps yesterday and removes observations older than 72 hours without filling gaps',()=>{
  const old=retainNativeIntraday(null,capture());
  const shifted=hours=>{const next=capture(),shift=hours*3600000;
    next.chart.aggregates=next.chart.aggregates.map(b=>({...b,time:b.time+shift}));
    next.receivedAt+=shift;next.chart.lastAggregateEndTime+=shift;return next;};
  const within=retainNativeIntraday(old,shifted(49));
  assert.equal(within.bars.length,4);assert.equal(within.receipts.length,2);
  assert.ok(within.bars[2].startAt-within.bars[1].endAt>40*3600000);
  const outside=retainNativeIntraday(old,shifted(73));
  assert.equal(outside.bars.length,2);assert.equal(outside.bars[0].startAt,start+73*3600000);
  assert.equal(outside.receipts.length,1);assert.equal(outside.retentionHours,72);
});
test('a provider cadence change starts a separate series instead of mixing observations',()=>{
  const old=retainNativeIntraday(null,capture()),next=capture();next.chart.resolution=300000;
  const row=retainNativeIntraday(old,next);assert.equal(row.cadenceMs,300000);assert.ok(row.bars.every(b=>b.endAt-b.startAt===300000));
});
test('atomic archive persists raw provenance, rejects invalid captures and cannot overwrite a corrupt archive',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'intraday-retention-')),file=path.join(dir,'private','observations.json');
  try{
    const result=await saveNativeIntradayCaptures(file,[capture(),{...capture(),isin:'invalid'}],start+4*step);
    assert.equal(result.retainedInstruments,1);assert.equal(result.rejected,1);
    const record=JSON.parse(await fs.readFile(file));assert.equal(record.rows[isin].bars.length,2);assert.equal(record.rows[isin].calendarStatus,'unverified');assert.equal(record.retentionHours,72);
    const receipt=record.rows[isin].receipts.at(-1),raw=gunzipSync(await fs.readFile(path.join(path.dirname(file),receipt.rawFile)));
    assert.deepEqual(JSON.parse(raw),capture().chart);assert.equal(createHash('sha256').update(raw).digest('hex'),receipt.rawSha256);
    await fs.writeFile(file,'invalid json');await assert.rejects(saveNativeIntradayCaptures(file,[capture()],start+4*step));assert.equal(await fs.readFile(file,'utf8'),'invalid json');
  }finally{await fs.rm(dir,{recursive:true,force:true});}
});
test('simultaneous processes retain disjoint instruments without a read-modify-write loss',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'intraday-concurrent-')),file=path.join(dir,'observations.json');
  const moduleUrl=new URL('../autorun/stable-intraday-retention.mjs',import.meta.url).href;
  const script="const {saveNativeIntradayCaptures}=await import(process.argv[1]);const capture=JSON.parse(process.argv[3]);console.log(JSON.stringify(await saveNativeIntradayCaptures(process.argv[2],[capture],capture.receivedAt+600000)));";
  const run=async value=>{
    const child=spawn(process.execPath,['--input-type=module','-e',script,moduleUrl,file,JSON.stringify(value)],{stdio:['ignore','pipe','pipe']});
    let stdout='',stderr='';child.stdout.on('data',b=>stdout+=b);child.stderr.on('data',b=>stderr+=b);
    const [exit]=await once(child,'close');assert.equal(exit,0,stderr);return JSON.parse(stdout);
  };
  try{
    const other=capture();other.isin='US0378331005';other.requestId=other.isin+'.TIB';other.identity.isin=other.isin;
    const results=await Promise.all([run(capture()),run(other)]);
    assert.ok(results.every(r=>r.status==='observations_only_not_stability_verified'&&r.captured===1));
    const record=JSON.parse(await fs.readFile(file));assert.deepEqual(Object.keys(record.rows).sort(),[isin,other.isin].sort());
    for(const row of Object.values(record.rows))assert.equal(row.bars.length,2);
    await assert.rejects(fs.stat(file+'.write.lock'),{code:'ENOENT'});
  }finally{await fs.rm(dir,{recursive:true,force:true});}
});
test('an active lock fails closed without changing archive or deleting the owner lock',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'intraday-live-lock-')),file=path.join(dir,'observations.json'),lock=file+'.write.lock';
  try{
    await saveNativeIntradayCaptures(file,[capture()],start+4*step);
    const before=await fs.readFile(file,'utf8'),lease=JSON.stringify({pid:process.pid,at:Date.now()-120000,token:'other-live-owner'});
    await fs.writeFile(lock,lease);
    const result=await saveNativeIntradayCaptures(file,[capture()],start+4*step,{lockWaitMs:40});
    assert.equal(result.status,'archive_busy');assert.equal(result.captured,0);assert.equal(result.pendingCaptures,1);
    assert.equal(await fs.readFile(file,'utf8'),before);assert.equal(await fs.readFile(lock,'utf8'),lease);
  }finally{await fs.rm(dir,{recursive:true,force:true});}
});
test('only an old lock whose process has actually exited is recovered',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'intraday-dead-lock-')),file=path.join(dir,'observations.json'),lock=file+'.write.lock';
  try{
    const child=spawn(process.execPath,['-e','process.exit(0)'],{stdio:'ignore'});await once(child,'close');
    assert.throws(()=>process.kill(child.pid,0),{code:'ESRCH'});
    await fs.writeFile(lock,JSON.stringify({pid:child.pid,at:Date.now()-120000,token:'dead-owner'}));
    const result=await saveNativeIntradayCaptures(file,[capture()],start+4*step);
    assert.equal(result.captured,1);assert.equal(result.status,'observations_only_not_stability_verified');
    await assert.rejects(fs.stat(lock),{code:'ENOENT'});await assert.rejects(fs.stat(lock+'.recovery'),{code:'ENOENT'});
  }finally{await fs.rm(dir,{recursive:true,force:true});}
});
