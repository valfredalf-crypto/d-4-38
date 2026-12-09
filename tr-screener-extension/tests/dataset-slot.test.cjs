const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {beginDatasetSlot}=require('../autorun/dataset-slot.cjs');
test('a completed slot suppresses duplicate execution but the next slot verifies an unchanged export',t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'dataset-slot-'));t.after(()=>fs.rmSync(base,{recursive:true,force:true}));const t0=18000000000+6000;
 const a=beginDatasetSlot(base,t0);assert.equal(a.status,'claimed');assert.equal(beginDatasetSlot(base,t0+1).status,'in_progress');
 const info={rows:1,exportId:'same',checkedAt:new Date(t0).toISOString()};fs.writeFileSync(path.join(base,'verifiche-codex','verifica-'+t0+'.json'),JSON.stringify(info));a.release();
 const dup=beginDatasetSlot(base,t0+10);assert.equal(dup.status,'already_verified');assert.deepEqual(dup.existing,info);
 const next=beginDatasetSlot(base,t0+1800000);assert.equal(next.status,'claimed');next.release();
});
test('a stale dead owner can be replaced after an interrupted run',t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'dataset-crashed-'));t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 const dir=path.join(base,'verifiche-codex');fs.mkdirSync(dir);fs.writeFileSync(path.join(dir,'dataset-verifica-attiva.lock'),JSON.stringify({pid:2147483647,token:'interrupted'}));const a=beginDatasetSlot(base);assert.equal(a.status,'claimed');a.release();
});
