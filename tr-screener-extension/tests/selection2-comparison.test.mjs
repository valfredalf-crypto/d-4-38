import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {selectCandidates,getBalancedCandidates,riskForWeekly} from '../autorun/balanced-candidates.mjs';
import {syntheticWeeklyEvidence} from './fixtures/weekly-trend.mjs';
const now=Date.UTC(2026,11,9,19,45), etf='IE00BK5BQT80', stock='US29084Q1004';
const screen=(kind,isin,name,extra={})=>({kind,id:kind,name,verified:true,membershipAsOf:now-3000,rows:[{isin,name:isin,quoteAt:now-5000,quoteVenue:'TIB',quoteRouteVerified:true,netEUR:200,capitalEUR:5000,horizonDays:365}],...extra});
test('only attested memberships, account-routed ISIN and two exact screen names are considered',()=>{
 const source={screens:[screen('etf',etf,'ETF Selezione 2'),screen('STOCK',stock,'Azioni selezione 2',{id:null,source:'authenticated_rendered_screen',uiEvidence:{at:now-3000,rows:[{isin:stock}]}})]};
 const good=selectCandidates(source,now);
 assert.deepEqual(good.scopeCounts,{etf2:1,stock2:1});assert.equal(good.picks.length,2);assert.equal(good.picks[1].assetType,'stock');
 assert.equal(selectCandidates({screens:[screen('etf',etf,'ETF Generici'),screen('stock',stock,'Azioni selezione 2',{verified:false})]},now).picks.length,0);
 source.screens[0].rows[0].quoteRouteVerified=false;
 assert.equal(selectCandidates(source,now).picks.length,1);
});
test('returns independent horizons and filters stale quotes at read time',async()=>{
 const base=await fs.mkdtemp(path.join(os.tmpdir(),'tr-ref-')),root=path.join(base,'push');
 try{const dir=path.join(root,'data','cache','balanced-candidates');await fs.mkdir(dir,{recursive:true});
 const rows=[7,91,365].map(horizonDays=>({isin:stock,horizonDays,netEUR:horizonDays,quoteAt:now-1000,membershipAsOf:now-3600000}));
 await fs.writeFile(path.join(dir,'screen-live.json'),JSON.stringify({schema:1,asOf:now,scopeCounts:{stock2:1},examined:1,rows}));
 assert.equal((await getBalancedCandidates({root,asOf:now,horizonDays:7})).rows.length,0,'fresh quotes alone do not prove stable growth');
 const evidence=syntheticWeeklyEvidence(stock,now);
 const privateDir=path.join(base,'mobile','private');await fs.mkdir(privateDir,{recursive:true});
 await fs.writeFile(path.join(privateDir,'stable-weekly-trend.json'),JSON.stringify({schema:1,rows:{[stock]:evidence}}));
 for(const h of [7,90,91,365]){
  const a=await getBalancedCandidates({root,asOf:now,horizonDays:h});assert.equal(a.rows.length,1);assert.equal(a.rows[0].horizonDays,h);assert.equal(a.rows[0].netEUR,h===90?91:h);
 }
 assert.equal((await getBalancedCandidates({root,asOf:now+121000,horizonDays:7})).rows.length,0);
 }finally{await fs.rm(base,{recursive:true,force:true});}
});
test('weekly drawdown is computed on closed weeks only',()=>{
 const records=Array.from({length:54},(_,i)=>({close:i===30?75:i===53?1:100}));assert.equal(riskForWeekly({aggregates:records}),.25);
});
