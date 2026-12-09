import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, webcrypto } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { gzipSync } from 'node:zlib';

const content = readFileSync(new URL('../content.js', import.meta.url), 'utf8');
const ui = content.slice(content.indexOf('  // Algsto screener views.'), content.indexOf('  const cryptoCacheReady'));
const end = Date.UTC(2026, 11, 8, 23, 59, 59);
const excluded = { isin: 'JE00BDD9Q956', kind: 'etf', name: 'ETC verificato' };
const ordinary = { isin: 'US02079K3059', kind: 'stock', name: 'Alphabet' };

function setup(network = {}, clock = null) {
  const Clock=class extends Date { static now(){return clock??Date.now();} };
  const calls = [];
  const quotes = new Map();
  const fit = { isin: ordinary.isin, horizonId:'1y', modelId:'fixture', status:'available', referenceCloseEUR:100,
    historyAt:end, historyCount:200, cadence:'daily', yearsUsed:[1], priceBasis:'split_adjusted_price' };
  const metrics = { status:'available', incomeBasis:'price_plus_cash_dividends', meanNetPriceOnlyEUR:120, meanNetPriceOnlyPct:2.4,
    probabilityProfitPriceOnlyPct:55, p10NetPriceOnlyPct:-7, meanNetEUR:220, meanNetPct:4.4, probabilityProfitPct:60, p10NetPct:-5,
    targetPriceEUR:105, priceReturnPct:5 };
  function val(type, _fit, options) { calls.push([type, options]); return metrics; }
  const api = runInNewContext(ui + '\n({algReadAsset,algCells,algProject,algMetrics,algReference,algExcluded,algFits,algNative,algRecords,algCatalogRows,algstoQuoteIdsForStreams,algSnapshot,algAssetUrl,algFeed,algWhen,active(a){algActive=a;}})', {
    ALGSTO_SEED:{rows:{[ordinary.isin]:{kind:'stock', name:ordinary.name, fits:{'1y':fit}, historySource:'Fonte documentata',
      replay:{'1y':{status:'matured', originDate:'2025-12-09',endDate:'2026-12-08',predictedNetPct:2,observedNetPct:3,errorPp:-1}}},
      [excluded.isin]:{kind:'etf',name:excluded.name,excludedAssetClass:'ETC',historyReason:'Titolo di debito',fits:{}}}},
    ALGSTO_ENGINE:{modelId:'fixture', priceAtClose:(...args)=>val('close',...args),price:(...args)=>val('live',...args)},
    pgExecutableQuote:r=>{calls.push(['quote',r.isin]);return quotes.get(r.isin)||{ok:false,why:'Quotazione scaduta'};},
    document:{addEventListener(){},hidden:false},window:{},setInterval(){},setTimeout(){},clearTimeout(){},addEventListener(){},PG_EXECUTABLE_MAX_AGE:120000,
    Intl,Date:Clock,Map,Set,performance,crypto:webcrypto,TextDecoder,URL,Blob,DecompressionStream,atob,
    fetch:async url=>({ok:!!network[url],status:network[url]?200:404,arrayBuffer:async()=>new TextEncoder().encode(network[url]).buffer})
  });
  const a = {h:'1y',mode:'close',basis:'price',results:new Map(),ranks:new Map()};
  return {api,a,calls,quotes,metrics,fit};
}

test('la data UTC della chiusura non diventa un orario di quotazione del giorno successivo', () => {
  const {api,a,fit,quotes}=setup({},end+60000);
  let result=api.algProject(ordinary,'1y','close',end+10,5000,'price');
  a.results.set(ordinary.isin,result);
  let cells=api.algCells(a,ordinary);
  assert.equal(cells.values[3],'100 €'); assert.equal(cells.values[4],'Seduta 08/12/2026');
  assert.match(cells.tips[4],/Orario effettivo dello scambio non disponibile/);
  assert.equal(cells.values[5],'105 €'); assert.match(cells.values[11],/08\/12\/2026/);
  assert.equal(cells.values[13],'09/12/2025 → 08/12/2026');
  fit.cadence='weekly';
  assert.equal(api.algCells(a,ordinary).values[4],'Barra disponibile 08/12/2026');
  a.mode='live'; a.results.clear();
  quotes.set(ordinary.isin,{ok:true, ask:101, askAt:end+60000, bidAt:end, quoteAt:end,exchange:'LSX'});
  cells=api.algCells(a,ordinary);
  assert.equal(cells.values[3],'101 €'); assert.match(cells.values[4],/09\/12\/2026, 01:00/);
  assert.match(cells.tips[3],/LSX/);
});

test('la graduatoria confronta la stessa base di reddito e mostra mancanti prezzi e probabilità', () => {
  const {api,a,metrics,calls}=setup();
  const r=api.algProject(ordinary,'1y','close',end,5000,'price');
  assert.equal(calls[0][1].spreadBps,20);
  assert.deepEqual(Object.values(api.algMetrics(r.z,'price')),[120,2.4,55,-7]);
  assert.deepEqual(Object.values(api.algMetrics(r.z,'income')),[220,4.4,60,-5]);
  assert.equal(api.algMetrics({...metrics,incomeBasis:'price_only'},'income'),null);
  assert.equal(api.algMetrics({...metrics,p10NetPriceOnlyPct:null},'price'),null);
  a.mode='live'; const missing=api.algProject(ordinary,'1y','live',end,5000,'price'); a.results.set(ordinary.isin,missing);
  const c=api.algCells(a,ordinary);
  assert.deepEqual(Array.from(c.values.slice(3,11)),Array(8).fill('n.d.'));
  assert.equal(c.values[12],'Quotazione scaduta');
});

test('ETC ed ETN restano consultabili ma nessun fit, ticker o sottoscrizione li inserisce in classifica ETF', () => {
  for (const type of ['ETC','ETN']) {
    const {api,a,fit,calls}=setup();
    api.algRecords.get(excluded.isin).excludedAssetClass=type;
    api.algFits.set(excluded.isin,{kind:'etf',fits:{'1y':{...fit,isin:excluded.isin,historyAt:end+1}}});
    api.algNative.etf.set(excluded.isin,{isin:excluded.isin});
    assert.equal(api.algCatalogRows('etf')[0].isin,excluded.isin);
    assert.match(api.algProject(excluded,'1y','live',end,5000,'price').reason,new RegExp(type));
    a.mode='live'; a.pageRows=[excluded]; a.fitted=[excluded]; api.active(a);
    assert.equal(api.algstoQuoteIdsForStreams(end).length,0);
    const c=api.algCells(a,excluded); assert.equal(c.values[3],'n.d.'); assert.equal(c.values[7],'n.d.');
    assert.match(c.values[12],new RegExp(type)); assert.equal(calls.length,0);
  }
});

test('gli aggiornamenti verificano indice, byte e conteggi prima di sostituire i risultati esistenti', async () => {
  const host='https://cdn.jsdelivr.net/gh/prova/public/v1/snapshots/1/';
  const hash=s=>createHash('sha256').update(s).digest('hex');
  const shard=JSON.stringify({rows:{[ordinary.isin]:{kind:'stock',name:ordinary.name}}});
  const m={schema:1,snapshotId:'1',modelId:'fixture',asOf:'2026-12-08',shards:[{file:'r.json',size:Buffer.byteLength(shard),sha256:hash(shard),count:1}]};
  const net={[host+'r.json']:shard,[host+'manifest.json']:JSON.stringify(m)};
  const {api}=setup(net);api.active({});assert.equal(await api.algSnapshot(host+'manifest.json',hash(net[host+'manifest.json']),false),true);
  assert.equal(api.algFeed.total,1);
  assert.throws(()=>api.algAssetUrl('../other.json',host+'manifest.json'));
  await assert.rejects(api.algSnapshot(host+'manifest.json',hash(net[host+'manifest.json']),true,{snapshotId:'2',asOf:m.asOf}),/diversa dall’indice/);
  for(const [key,value,message] of [['sha256','0'.repeat(64),/SHA-256/],['count',2,/conteggio/]]) {
    const changed={...m,snapshotId:'2',shards:[{...m.shards[0],[key]:value}]};net[host+'manifest.json']=JSON.stringify(changed);
    await assert.rejects(api.algSnapshot(host+'manifest.json',hash(net[host+'manifest.json']),true),message);
    assert.equal(api.algFeed.snapshot,'1');assert.equal(api.algRecords.size,1);
  }
});

test('gli shard chiari e gzip danno gli stessi byte verificati, con limiti prima del digest', async () => {
  const url='https://cdn.jsdelivr.net/snapshots/a/rows-0001.json', meta=url.replace('rows-0001','index');
  const raw=JSON.stringify({rows:{[ordinary.isin]:{kind:'stock',name:'Titolo dà €'}}});
  const canonical=Buffer.from(raw), hash=createHash('sha256').update(canonical).digest('hex');
  const wrap=bytes=>JSON.stringify({algstoGzip:gzipSync(bytes).toString('base64')});
  const network={[url]:raw};const {api}=setup(network);
  assert.equal((await api.algReadAsset(url,hash,canonical.length)).rows[ordinary.isin].name,'Titolo dà €');
  network[url]=wrap(canonical);
  assert.equal((await api.algReadAsset(url,hash,canonical.length)).rows[ordinary.isin].name,'Titolo dà €');
  await assert.rejects(api.algReadAsset(url,'0'.repeat(64),canonical.length),/SHA-256/);
  network[meta]=network[url];
  await assert.rejects(api.algReadAsset(meta,hash,null),/SHA-256/);
  network[url]=wrap(Buffer.alloc(1024*1024,65));
  await assert.rejects(api.algReadAsset(url,hash,8192),/dimensione/);
  network[url]=JSON.stringify({algstoGzip:Buffer.from('bad gzip').toString('base64')});
  await assert.rejects(api.algReadAsset(url,hash,canonical.length));
});
