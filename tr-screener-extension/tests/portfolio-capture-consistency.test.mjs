import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {readReviewCapture,assertReportHoldings,reviewMatchesSnapshot} from '../autorun/portfolio-report-capture.mjs';
import {buildReview} from '../autorun/revisione-portafoglio.mjs';
import {formatPortfolioReport} from '../autorun/report-portafoglio.mjs';
import {archivePortfolioBundle} from '../autorun/portfolio-report-sync.mjs';

const now = Date.UTC(2026,11,10,8,31,17);
const stamp = now-20000;
function portfolio(id,when) {
  return {schemaVersion:1,id:'pc-'+when,generatedAt:when,source:{kind:'trade-republic-session',collectedAt:when,portfolioComplete:true},
    positions:[{id,name:id,marketValueEUR:250.01,quantity:10}],cashEUR:42,observedAllocation:{totalObservedEUR:250.01},
    reallocation:{byPosition:[],constraints:{maxPositionWeightPct:15}},rankings:[]};
}
async function fixture(t,source,snapshot) {
  const d=await fs.mkdtemp(path.join(os.tmpdir(),'tr-pair-')); t.after(()=>fs.rm(d,{recursive:true,force:true}));
  const root=path.join(d,'mobile','private'); const reports=path.join(root,'revisioni-portafoglio');
  await fs.mkdir(reports,{recursive:true});
  await Promise.all([['source',source],['snapshot',snapshot]].map(([k,v])=>fs.writeFile(path.join(root,'portfolio-'+k+'.json'),JSON.stringify(v))));
  return {d,root,reports};
}
async function produce(source,snapshot) {
  const review=await buildReview({source,snapshot,asOf:now});
  review.captureId=snapshot.id;
  return {review,text:formatPortfolioReport(snapshot,review)};
}

test('new complete snapshot after older raw capture provides identical positions to all consumers',async t=>{
  const old=portfolio('OLD',stamp-86400000),current=portfolio('NEW',stamp),{d}=await fixture(t,old,current);
  const input=await readReviewCapture(d,()=>now);
  const {review,text}=await produce(input.source,input.snapshot);
  assert.deepEqual(review.positions.map(p=>p.isin),['NEW']);assert.equal(review.cashEUR,42);
  assert.equal(review.sourceAt,stamp);assert.ok(reviewMatchesSnapshot(review,input.snapshot));
  assert.doesNotThrow(()=>assertReportHoldings(review,text));
  const next=portfolio('LATER',now+1);
  assert.equal(reviewMatchesSnapshot(review,next),false);
  assert.throws(()=>assertReportHoldings(review,formatPortfolioReport(old,review)),/Data delle posizioni/);
  assert.throws(()=>assertReportHoldings(review,text.replace('250,01','250,00')),/Totale o liquidità/);
});

test('same acquisition with conflicting amounts is rejected after bounded reread',async t=>{
  const snap=portfolio('HELD',stamp),wrong=structuredClone(snap);wrong.positions[0].marketValueEUR+=0.01;
  const {d}=await fixture(t,wrong,snap);
  await assert.rejects(readReviewCapture(d,()=>now),/non riconciliate/);
});

test('a reconciled but unloaded zero-value position cannot produce a review',async t=>{
  const snap=portfolio('HELD',stamp);snap.positions[0].marketValueEUR=0;
  const {d}=await fixture(t,snap,snap);
  await assert.rejects(readReviewCapture(d,()=>now),/valore o quantità/);
});

test('replay rejects old mixed TXT and JSON and cannot attach newer changing holdings',async t=>{
  const snap=portfolio('NEW',stamp),{d,reports}=await fixture(t,snap,snap);
  const {review,text}=await produce(snap,snap);
  const stem=path.join(reports,new Date(now).toISOString().replace(/:/g,'-'));
  await fs.writeFile(stem+'.json',JSON.stringify(review));
  const args={nativeDirectory:d,reportFile:stem+'.txt',slotAt:review.slotAt,asOf:now,snapshot:portfolio('OTHER',stamp+1000)};
  const wrong=portfolio('OLD',stamp);
  await fs.writeFile(stem+'.txt',formatPortfolioReport(wrong,review));
  await assert.rejects(archivePortfolioBundle(args),/Posizione o importo/);
  await fs.writeFile(stem+'.txt',text);
  const {bundle}=await archivePortfolioBundle(args);
  assert.equal(bundle.snapshot,null);assert.equal(bundle.archivedSnapshot,null);assert.equal(bundle.report.text,text);
});
