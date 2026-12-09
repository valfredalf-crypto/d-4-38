import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {previousCompleteAnalysis,saveCompleteAnalysis} from '../autorun/mobile/segnali/last-complete-analysis.mjs';
import {formatPortfolioReport} from '../autorun/report-portafoglio.mjs';

test('the dated fallback uses only a complete delivery from the same account',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'tr-last-complete-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const now=1780000000000,context='verified_session_A_01',source={cashEUR:-.03,cashAccountContext:context,source:{method:'passive_visible_dom',accountContext:context,collectedAt:now-4000}};
 const terms=[30,91,183,365,1095].map((horizonDays,i)=>({horizon:['1m','3m','6m','1y','3y'][i],horizonDays,comparison:{status:'available',holdNetEUR:1,switchNetEUR:2,deltaEUR:1,baseEUR:10}}));
 const snapshot={id:'pc-'+now,generatedAt:now,source:{collectedAt:source.source.collectedAt},positions:[],reallocation:{byPosition:[{fromName:'Uno',fromId:'source',horizons:[{horizonDays:91,scenarios:[{fromId:'source',toId:'alt',toName:'Lo storico',sellQty:1,buyQty:1,amountEUR:10,buyValueEUR:8,taxBasisKnown:true,quoteAt:now-1000,targetPerformance:terms}]}]}]}};
 const delivery={id:snapshot.id,at:now,http:201,accepted:5,total:5},empty={id:'pc-refresh',positions:[],source:{collectedAt:now},reallocation:{byPosition:[]}};
 assert.equal(await saveCompleteAnalysis(dir,source,snapshot,{...delivery,accepted:4}),false);
 assert.equal(await saveCompleteAnalysis(dir,source,snapshot,{...delivery,id:'other'}),false);
 assert.equal(await saveCompleteAnalysis(dir,source,snapshot,delivery),true);
 assert.equal(await previousCompleteAnalysis(dir,source,snapshot,now+1000),null);
 assert.equal(await previousCompleteAnalysis(dir,{...source,source:{...source.source,accountContext:context+'B'}},empty,now+1000),null);
 const historic=await previousCompleteAnalysis(dir,source,empty,now+1000);assert.deepEqual(historic,snapshot);
 const report=formatPortfolioReport(empty,{asOf:now+1000},historic);assert.match(report,/Ultima analisi completa/);assert.match(report,/Lo storico/);assert.match(report,/capitale totale netto previsto/);
 const file=path.join(dir,'mobile/private/ultima-analisi-completa.json'),record=JSON.parse(await fs.readFile(file));record.snapshot.positions.push({id:'alterato'});await fs.writeFile(file,JSON.stringify(record));assert.equal(await previousCompleteAnalysis(dir,source,empty,now+1000),null);
});
