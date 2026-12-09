import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {readScreenReferences} from '../autorun/screener-reference.mjs';

test('binds to the exact tab, excludes catalog-only observations, and retains missing coverage',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'tr-screen-test-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const now=Date.now(),at=now-5000,id='exp-'+at+'-abcd',folder=path.join(root,'esportazioni','.partial-'+id),etfId='example';
 const put=(file,value)=>fs.writeFile(file,JSON.stringify(value));await fs.mkdir(folder,{recursive:true});
 const etf='IE00B4L5Y983',other='IE00BP3QZB59',stock='US29084Q1004',unrelated='US9581021055';
 const row=(isin,assetType,sourceNames)=>({isin,assetType,name:isin,sourceNames,calculatedAt:at-300,capitalEUR:5000,pg:{'1w':{status:'conditional_uncalibrated',meanNetEUR:5,p10NetEUR:-8,probabilityProfitPct:56},'1y':{status:'conditional_uncalibrated',meanNetEUR:60,p10NetEUR:-80,probabilityProfitPct:67}}});
 const rows=[row(etf,'ETF',['ETF.receivedRaw:'+etfId]),row(other,'ETF',['catalog']),row(stock,'STOCK',['catalog']),row(unrelated,'STOCK',['stock_endpoint_unfiltered'])];
 await put(path.join(folder,'000000.json'),rows);
 for(const ext of ['csv','json'])await fs.writeFile(path.join(root,'esportazioni','trade-republic-'+id+'.'+ext),'ok');
 await put(path.join(folder,'receipt.json'),{ok:true,id,righe:4,csvBytes:2,jsonBytes:2});
 await put(path.join(folder,'manifest.json'),{id,expectedRows:4,metadata:{selectionState:[{id:etfId,name:'ETF selezione 2',state:{filters:{}}}],etfLoad:{observed:[{screenerId:etfId,observedAt:at,expectedFromApp:3,observedUnique:2}]}}});
 await put(path.join(root,'dati-etf.json'),{t:at,righe:[etf,other].map(isin=>({r:{isin},valido:true}))});
 await put(path.join(root,'ultima-verifica.json'),{t:now-100,classifica:[{scheda:'Azioni selezione 2',righe:2,prime:[[stock,'EMCOR']]},{scheda:'Portafoglio',righe:1,prime:[[unrelated,'Other']]}]});
 const result=await readScreenReferences({nativeRoot:root,now});
 assert.deepEqual(result.screens.map(s=>s.rows.map(r=>r.isin)),[[etf],[stock]]);assert.deepEqual(result.screens.map(s=>s.complete),[false,false]);assert.equal(result.screens[0].rows[0].forecasts['1w'].horizonDays,7);assert.equal(result.screens[1].id,null);assert.equal(result.screens[1].rows[0].quoteRouteVerified,false);
 await put(path.join(root,'ultima-verifica.json'),{t:now,classifica:[{scheda:'Portafoglio',prime:[[unrelated,'Other']]}]});
 assert.equal((await readScreenReferences({nativeRoot:root,now})).screens[1].rows[0].isin,stock);
});

test('browser records the authenticated screen and every visible unique ISIN only',async()=>{
 const source=await fs.readFile(new URL('../content.js',import.meta.url),'utf8');
 const helper=source.slice(source.indexOf('  function documentedSelection('),source.indexOf('  function isSelStockId('));
 const isServer=()=>true,nativeId=()=> 'testUuid',dir={map:new Map([['testUuid',{name:'Azioni selezione 2'}]])};
 const get=new Function('isServer','screenerIdOf','sid','selList',helper+'\nreturn documentedSelection;')(isServer,nativeId,nativeId,dir);
 const rows=[{isin:'US29084Q1004'},{isin:'US9581021055'},{isin:'US29084Q1004'},{id:'other'}];
 assert.deepEqual(get({props:{rows}},'Azioni selezione 2').members,['US29084Q1004','US9581021055']);
 assert.deepEqual(get({props:{rows}},'ETF selezione 2'),{});assert.deepEqual(get({props:{rows}},'Portafoglio'),{});
 assert.deepEqual(get({props:{rows:[]}},'Azioni selezione 2').members,[]);
});
