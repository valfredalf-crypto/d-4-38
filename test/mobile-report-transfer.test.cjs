const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const http=require('node:http');
const {gzipSync}=require('node:zlib');
const {createHash}=require('node:crypto');
const {chromium,webkit,devices}=require('playwright');
const sha=x=>createHash('sha256').update(x).digest('hex');
const root=path.join(__dirname,'..','public');
function snapshot(asOf,id){return {schemaVersion:1,id,generatedAt:asOf,source:{kind:'trade-republic-session',collectedAt:asOf-1000,portfolioComplete:true},positions:[{id:'IE0000000000',name:'Titolo verificato',quantity:12,marketValueEUR:1200}],cashEUR:0,rankings:[],reallocation:{proposals:[],byPosition:[]}};}
function bundle(now,{archived=true,current=false,asOf=now-10000}={}){
 const text='TR Segnali · Revisione del portafoglio\n'+Array.from({length:300},(_,i)=>'Riga privata '+i+' '+sha('record'+i)).join('\n')+'\n<script>window.injected=true</script>';
 return {schema:1,kind:'tr-portfolio-report-bundle-v1',report:{asOf,slotAt:asOf-asOf%1800000,text,bytes:Buffer.byteLength(text),sha256:sha(text)},
  snapshot:current?snapshot(asOf-1000,'new-current'):null,archivedSnapshot:archived?snapshot(asOf-3600000,'historical'):null,
  archive:{status:'local_mirror_verified',cloudUploadVerified:false},accountStatus:current?'observed_recently':'fresh_portfolio_unavailable'};
}
function messages(b,now){
 const raw=Buffer.from(JSON.stringify(b)),gz=gzipSync(raw),size=2000,count=Math.ceil(gz.length/size);
 return Array.from({length:count},(_,index)=>({kind:'tr-private-report-part-v1',at:now,reportAt:b.report.asOf,sha256:sha(raw),index,count,data:gz.subarray(index*size,(index+1)*size).toString('base64')}));
}
async function serve(){
 const types={'.mjs':'text/javascript','.js':'text/javascript','.html':'text/html','.css':'text/css','.png':'image/png','.webmanifest':'application/manifest+json'};
 const server=http.createServer(async(req,res)=>{try{
  let file=path.resolve(root,'.'+new URL(req.url,'http://localhost').pathname);if(!file.startsWith(root+path.sep))throw Error('outside');
  if((await fs.stat(file)).isDirectory())file=path.join(file,'index.html');const raw=await fs.readFile(file);
  res.writeHead(200,{'content-type':types[path.extname(file)]||'application/octet-stream','cache-control':'no-store'});res.end(raw);
 }catch{res.writeHead(404);res.end('Not found');}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));return {server,site:'http://127.0.0.1:'+server.address().port+'/segnali/mobile/?tab=reallocate'};
}
test('complete private report import works on WebKit and Chromium',async t=>{
 const {server,site}=await serve();t.after(()=>new Promise(resolve=>server.close(resolve)));
 for(const [name,engine] of [['webkit',webkit],['chromium',chromium]]){
  const browser=await engine.launch(name==='chromium'?{executablePath:'/usr/bin/chromium',args:['--no-sandbox']}:{});
  try{
   if(name==='chromium')await t.test('service worker push handler imports the complete report and refreshes the open app',async()=>{
    const context=await browser.newContext({...devices['iPhone 13'],permissions:['notifications']});
    try{
     const page=await context.newPage();await page.goto(site);await page.evaluate(async()=>navigator.serviceWorker.ready);
     await page.reload();const worker=context.serviceWorkers()[0];assert.ok(worker);
     const now=Date.now(),wire=messages(bundle(now,{current:true}),now);
     await worker.evaluate(async parts=>{
      self.registration.showNotification=async()=>{};
      for(const m of parts){const tasks=[],event=new Event('push');Object.defineProperty(event,'data',{value:{json:()=>m}});event.waitUntil=p=>tasks.push(p);self.dispatchEvent(event);await Promise.all(tasks);}
     },wire);
     await page.waitForFunction(()=>document.getElementById('report-sync-state')?.textContent.includes('importato automaticamente'));
     assert.match(await page.locator('#latest-review').textContent(),/Riga privata 299/);
     const data=await page.evaluate(async()=>({report:await(await import('./storage.mjs')).getReportData(),snapshot:await(await import('./storage.mjs')).getSnapshot()}));
     assert.equal(data.snapshot.id,'new-current');assert.equal(data.report.report.importedOnDevice,true);
    }finally{await context.close();}
   });
   await t.test(name+' out-of-order multipart persists across reload, duplicate chunks and archived dates',async()=>{
    const context=await browser.newContext({...devices['iPhone 13'],timezoneId:'Europe/Rome'});
    try{
     const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));const now=Date.now();
     await page.goto(site);const b=bundle(now),wire=messages(b,now).reverse();assert.ok(wire.length>2);
     const first=await page.evaluate(async parts=>{const s=await import('./storage.mjs');await s.receiveReportTransfer(parts[0]);await s.receiveReportTransfer(parts[0]);return s.getReportData();},wire);
     assert.equal(first.pending.received,1);assert.equal(first.report,null);await page.reload();
     const result=await page.evaluate(async parts=>{const s=await import('./storage.mjs');for(const m of parts)await s.receiveReportTransfer(m);return {data:await s.getReportData(),latest:await s.getSnapshot()};},wire.slice(1));
     assert.equal(result.latest,null,'archived portfolio must not become current');assert.deepEqual(result.data.archivedSnapshot,b.archivedSnapshot);
     assert.equal(result.data.report.report.text,b.report.text);assert.equal(result.data.report.importedOnDevice,true);assert.equal(result.data.pending,null);
     await page.reload();await page.locator('#positions article').waitFor({state:'attached'});
     assert.match(await page.locator('#sync-status').textContent(),/archiviato/);assert.match(await page.locator('#report-sync-state').textContent(),/importato automaticamente/);
     assert.match(await page.locator('#latest-review').textContent(),/Riga privata 299/);assert.match(await page.locator('#portfolio-note').textContent(),/Non è una verifica delle posizioni attuali/);
     assert.equal(await page.evaluate(()=>window.injected),undefined);assert.deepEqual(errors,[]);
     const duplicate=await page.evaluate(async m=>(await import('./storage.mjs')).receiveReportTransfer(m),wire[0]);assert.equal(duplicate.ignored,true);
    }finally{await context.close();}
   });
   await t.test(name+' old report cannot replace newer snapshot or report; archive selection is explicit',async()=>{
    const context=await browser.newContext({...devices['iPhone 13'],timezoneId:'Europe/Rome'});
    try{
     const page=await context.newPage(),now=Date.now(),latest=snapshot(now-1000,'latest-live');await page.goto(site);
     const b=bundle(now,{current:true}),wire=messages(b,now);
     const result=await page.evaluate(async({latest,wire})=>{const s=await import('./storage.mjs');await s.saveSnapshot(latest);for(const m of wire)await s.receiveReportTransfer(m);return s.getSnapshot();},{latest,wire});
     assert.deepEqual(result,latest);await page.reload();await page.waitForFunction(()=>document.getElementById('sync-status').textContent==='Snapshot recente');assert.match(await page.locator('#sync-status').textContent(),/Snapshot recente/);
     await page.getByRole('button',{name:/Mostra portafoglio archiviato/}).click();await page.waitForFunction(()=>document.getElementById('sync-status').textContent==='Portafoglio archiviato');assert.match(await page.locator('#sync-status').textContent(),/archiviato/);
     await page.getByRole('button',{name:/Torna al portafoglio più recente/}).click();await page.waitForFunction(()=>document.getElementById('sync-status').textContent==='Snapshot recente');assert.match(await page.locator('#sync-status').textContent(),/Snapshot recente/);
     const older=messages(bundle(now,{asOf:now-60000}),now);
     const state=await page.evaluate(async wire=>{const s=await import('./storage.mjs');const result=await s.receiveReportTransfer(wire[0]);return {result,data:await s.getReportData()};},older);
     assert.equal(state.result.ignored,true);assert.equal(state.data.report.report.asOf,b.report.asOf);
    }finally{await context.close();}
   });
   await t.test(name+' conflicting duplicate and corrupt contents preserve the prior current portfolio',async()=>{
    const context=await browser.newContext(devices['iPhone 13']);
    try{
     const page=await context.newPage(),now=Date.now(),latest=snapshot(now-1000,'latest-live');await page.goto(site);
     const wire=messages(bundle(now),now);
     const result=await page.evaluate(async({latest,wire})=>{const s=await import('./storage.mjs');await s.saveSnapshot(latest);await s.receiveReportTransfer(wire[0]);let error='';try{await s.receiveReportTransfer({...wire[0],data:wire[0].data.replace(/^./,wire[0].data[0]==='A'?'B':'A')});}catch(e){error=e.message;}return {error,latest:await s.getSnapshot()};},{latest,wire});
     assert.match(result.error,/duplicata/);assert.deepEqual(result.latest,latest);
     await page.evaluate(async()=>(await import('./storage.mjs')).clearPrivateData());
     const invalid=bundle(now);invalid.report.sha256='0'.repeat(64);const parts=messages(invalid,now);
     const corrupt=await page.evaluate(async wire=>{const s=await import('./storage.mjs');let error='';try{for(const m of wire)await s.receiveReportTransfer(m);}catch(e){error=e.message;}return {error,data:await s.getReportData(),latest:await s.getSnapshot()};},parts);
     assert.match(corrupt.error,/Integrità del rapporto/);assert.equal(corrupt.latest,null);assert.equal(corrupt.data.report,null);
    }finally{await context.close();}
   });
  }finally{await browser.close();}
 }
});
