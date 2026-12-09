const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const http=require('node:http');
const {chromium,webkit,devices}=require('playwright');

const publicRoot=path.join(__dirname,'..','public');
const terms=[7,91,365];
function fixture(kind,now){
  const positions=Array.from({length:4},(_,i)=>({id:'DE000000000'+i,name:'Strumento di prova '+i,marketValueEUR:2500,quantity:25,priceEUR:100}));
  const byPosition=positions.map(p=>({fromId:p.id,horizons:terms.map(horizonDays=>{
    const makeRows=quoteAt=>Array.from({length:3},(_,i)=>({fromId:p.id,toId:'IE000000000'+i,fromName:p.name,toName:'Alternativa di prova '+i,
      horizonDays,amountEUR:500,buyValueEUR:400,sellQty:5,buyQty:4,incrementalEUR:-10-i,switchNetEUR:20-i,holdNetEUR:30,
      quoteAt,decision:'keep',executable:false}));
    const group={horizonDays,decision:'keep',scenarios:[],reason:'Quotazioni correnti non disponibili.'};
    if(kind==='live')group.scenarios=makeRows(now-1000);
    if(kind==='expired')group.scenarios=makeRows(now-300000);
    if(kind==='invalid')group.scenarios=[{...makeRows(now-1000)[0],toId:p.id}];
    if(['archived','rejected-archive','cross-midnight','legacy-midnight','seven-day-archive','overlong-archive','expired-seven-days','near-expiry'].includes(kind)){
      const sampledAt=['cross-midnight','legacy-midnight'].includes(kind)?now-600000:kind==='seven-day-archive'?now-2*86400000:
        kind==='expired-seven-days'?now-7*86400000:kind==='near-expiry'?now-7*86400000+1000:now-300000;
      group.lastComparison={status:'last_observed',sampledAt,
        validUntil:kind==='rejected-archive'?now-1:sampledAt+86400000,scenarios:makeRows(sampledAt-1000)};
      if(!['archived','rejected-archive','legacy-midnight'].includes(kind))group.lastComparison.archiveUntil=sampledAt+7*86400000+(kind==='overlong-archive'?1:0);
    }
    return group;
  })}));
  return {schemaVersion:1,id:'qa-'+kind+'-'+now,generatedAt:now,source:{kind:'trade-republic-session',collectedAt:now-1000,
    portfolioComplete:false},positions,cashEUR:0,rankings:[],reallocation:{status:'blocked',byPosition,proposals:[],
      scenarioCoverage:{asOf:now,totalPositions:4,examined:52,qualifiedPairs:kind==='live'?36:0}}};
}
async function serve(){
  const types={'.mjs':'text/javascript','.js':'text/javascript','.html':'text/html','.css':'text/css','.png':'image/png','.webmanifest':'application/manifest+json'};
  const server=http.createServer(async(req,res)=>{
    try{
      const requested=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
      let file=path.resolve(publicRoot,'.'+requested);
      if(!file.startsWith(publicRoot+path.sep))throw Error('Outside test root');
      if((await fs.stat(file)).isDirectory())file=path.join(file,'index.html');
      const content=await fs.readFile(file);
      res.writeHead(200,{'content-type':types[path.extname(file)]||'application/octet-stream','cache-control':'no-store'});res.end(content);
    }catch{res.writeHead(404);res.end('Not found');}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  return {server,site:'http://127.0.0.1:'+server.address().port+'/segnali/mobile/?tab=reallocate'};
}

test('empty comparisons leave the received review and recovery visible in mobile browsers',async t=>{
  const {server,site}=await serve();
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  for(const [name,engine] of [['webkit',webkit],['chromium',chromium]]){
    const browser=await engine.launch(name==='chromium'?{executablePath:'/usr/bin/chromium',args:['--no-sandbox']}:{});
    try{
      for(const kind of ['empty','invalid','live','expired','archived','rejected-archive','without-review','cross-midnight','legacy-midnight','seven-day-archive','overlong-archive','expired-seven-days','near-expiry']){
        await t.test(name+' '+kind,async()=>{
          const context=await browser.newContext({...devices['iPhone 13'],timezoneId:'Europe/Rome',...(name==='chromium'?{permissions:['notifications']}:{})});
          try{
            const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
            const now=['cross-midnight','legacy-midnight'].includes(kind)?Date.parse('2026-12-10T00:05:00+01:00'):Date.now();
            await page.addInitScript(fixed=>{Date.now=()=>fixed;},now);
            await page.goto(site);await page.evaluate(async()=>navigator.serviceWorker.ready);
            const data=fixture(kind,now),hasMatrix=['live','expired','archived','cross-midnight','seven-day-archive','near-expiry'].includes(kind);
            await page.evaluate(async({data,now,withReview})=>{
              const {saveSnapshot,saveAlert}=await import('./storage.mjs');
              await saveSnapshot(data);
              if(withReview)await saveAlert({kind:'portfolio_review',tag:'tr-review-'+Math.floor(now/1800000)*1800000,
                title:'Riepilogo ricevuto',body:'Riepilogo sintetico di prova. Il rapporto completo resta sul PC.',at:now});
            },{data,now,withReview:kind!=='without-review'});
            await page.reload();await page.locator('#funded-scenarios [data-from-id]').first().waitFor();
            assert.equal(await page.locator('#funded-scenarios [data-from-id]').count(),4);
            if(kind!=='without-review'){
              const review=page.locator('#latest-review > details');await review.waitFor();
              assert.equal(await review.evaluate(e=>e.open),!hasMatrix);
              assert.match(await review.textContent(),/Riepilogo sintetico di prova/);
            }else{
              assert.match(await page.locator('#latest-review').textContent(),/L’analisi non è ancora disponibile/);
              assert.doesNotMatch(await page.locator('#latest-review').textContent(),/matrice di confronto è disponibile/);
            }
            assert.equal(await page.locator('#analysis-recovery').evaluate(e=>e.hidden),hasMatrix);
            assert.equal(await page.locator('#funded-scenarios details.proposal').count(),hasMatrix?12:0);
            if(hasMatrix && kind!=='live'){
              const text=await page.locator('#funded-scenarios').textContent();
              assert.match(text,/Ultime previsioni disponibili/);
              assert.match(text,/Previsioni calcolate il.*con prezzi del/);
              assert.match(text,/Controllo del.*0 confronti correnti/);
              assert.doesNotMatch(text,/3 con quotazioni entro 2 minuti/);
              if(kind!=='expired'){
                assert.match(text,/3 alternative nell’ultima previsione del/);
                assert.doesNotMatch(text,/0 alternative confrontabili/);
              }
            }
            if(kind==='cross-midnight'){
              const archive=await page.locator('#funded-scenarios .historical-switches').first().textContent();
              assert.match(archive,/09\/12\/2026,? 23:55/);
              assert.match(archive,/09\/12\/2026,? 23:54/);
              const card=page.locator('#funded-scenarios .proposal').first();await card.locator(':scope > summary').click();
              await card.getByText('Previsione archiviata.',{exact:false}).waitFor();
              assert.match(await card.textContent(),/Previsione archiviata/);
              assert.doesNotMatch(await card.textContent(),/Cambio da valutare|Mantieni\./);
            }
            if(kind==='live'||kind==='near-expiry'){
              await page.evaluate(fixed=>{Date.now=()=>fixed;document.dispatchEvent(new Event('visibilitychange'));},now+(kind==='live'?120000:1000));
              if(kind==='live'){
                await page.locator('#funded-scenarios .historical-switches').first().waitFor();
                assert.doesNotMatch(await page.locator('#funded-scenarios').textContent(),/3 con quotazioni entro 2 minuti/);
              }else{
                await page.waitForFunction(()=>document.querySelectorAll('#funded-scenarios details.proposal').length===0);
                await page.waitForFunction(()=>document.querySelector('#latest-review > details')?.open===true);
                assert.equal(await page.locator('#analysis-recovery').evaluate(e=>e.hidden),false);
              }
            }
            assert.deepEqual(await page.evaluate(async()=>(await import('./storage.mjs')).getSnapshot()),data,'UI must preserve original quote and expiry fields');
            assert.deepEqual(errors,[]);
          }finally{await context.close();}
        });
      }
    }finally{await browser.close();}
  }
});
