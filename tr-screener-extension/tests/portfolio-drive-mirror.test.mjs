import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {archiveName,mirrorVerifiedReport} from '../autorun/portfolio-drive-mirror.mjs';
const slotAt=Date.parse('2026-12-09T21:00Z'),asOf=slotAt+604000;
test('Rome half-hour filename stays unique on the repeated October hour',()=>{
 assert.equal(archiveName(slotAt),'2026-12-09 22-00 - Analisi portafoglio TR Segnali.txt');
 assert.notEqual(archiveName(Date.parse('2026-10-25T00:30Z')),archiveName(Date.parse('2026-10-25T01:30Z')));
});
test('verified owner and sentinel publish a single byte-identical slot copy and preserve conflicting files',async t=>{
 const d=await fs.mkdtemp(path.join(os.tmpdir(),'drive-report-'));t.after(()=>fs.rm(d,{recursive:true,force:true}));
 const root=path.join(d,'mobile/private'),repo=path.join(root,'revisioni-portafoglio'),base=path.join(d,'Drive'),folder=path.join(base,'analisi portafoglio');
 await fs.mkdir(repo,{recursive:true});await fs.mkdir(folder,{recursive:true});
 const iso=new Date(asOf).toISOString().replace(/:/g,'-'),txt=path.join(repo,iso+'.txt'),data='TR Segnali · Revisione del portafoglio\n22:10:04';
 await fs.writeFile(path.join(repo,iso+'.json'),JSON.stringify({asOf,slotAt}));await fs.writeFile(txt,data);
 const args={nativeDirectory:d,reportFile:txt,slotAt,asOf};
 assert.equal((await mirrorVerifiedReport(args)).status,'mount_unverified');
 const sentinel={name:'2026-12-09 21-53 - Analisi portafoglio TR Segnali.txt',sha256:createHash('sha256').update('fixture').digest('hex'),bytes:7};
 await fs.writeFile(path.join(root,'codex-drive-owner-verifica.json'),JSON.stringify({normalUser:true,verified:folder,examined:[{base,matching:true,sentinel:true}],sentinel}));
 await fs.writeFile(path.join(folder,sentinel.name),'wrong');assert.equal((await mirrorVerifiedReport(args)).status,'mount_unverified');
 await fs.writeFile(path.join(folder,sentinel.name),'fixture');const pair=await Promise.all([mirrorVerifiedReport(args),mirrorVerifiedReport(args)]);
 assert.ok(pair.some(r=>r.status==='mirrored_locally'));assert.equal(await fs.readFile(path.join(folder,archiveName(slotAt)),'utf8'),data);
 assert.equal((await mirrorVerifiedReport(args)).status,'already_mirrored');
 await fs.writeFile(txt,data+'x');assert.equal((await mirrorVerifiedReport(args)).status,'slot_conflict');assert.equal(await fs.readFile(path.join(folder,archiveName(slotAt)),'utf8'),data);
 assert.equal((await mirrorVerifiedReport({...args,asOf:slotAt+1800000})).status,'invalid_slot');
});
