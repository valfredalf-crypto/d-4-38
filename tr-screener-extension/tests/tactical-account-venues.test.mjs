import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { deriveAccountVenues } from '../autorun/tactical-account-venues.mjs';

const now = Date.UTC(2026,11,9,16);
const isin = 'FR0010342592';
const suffix = ['bid','ask','bidAt','askAt','retrievedAt','exchange','bidCurrency','askCurrency',
  'currencyEvidence.bid.currency','currencyEvidence.ask.currency','source','requestId'];
const header = ['isin','assetType',...suffix.map(key=>'liveExecutableQuote.'+key),'note'];

async function scenario(changes = {}, extra = {}) {
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'tr-venue-test-'));
  const exportsDirectory=path.join(temp,'exports');
  const stamp=now-120000, id='exp-'+stamp+'-test', name='trade-republic-'+id+'.csv';
  const receipts=path.join(exportsDirectory,'.partial-'+id);
  await fs.mkdir(receipts,{recursive:true});
  const cryptoIsin=extra.isin||isin;
  const base={bid:'98,8',ask:'99,1',bidAt:stamp-2000,askAt:stamp-1000,retrievedAt:stamp,
    exchange:'TIB',bidCurrency:'EUR',askCurrency:'EUR','currencyEvidence.bid.currency':'EUR',
    'currencyEvidence.ask.currency':'EUR',source:'Trade Republic ticker',requestId:cryptoIsin+'.TIB',...changes};
  const quote = value=>'"'+String(value).replaceAll('"','""')+'"';
  const row = [cryptoIsin,extra.assetType||'ETF',...suffix.map(key=>base[key]),'note; "quoted"'].map(quote).join(';');
  const other = ['US0378331005','Stock',...suffix.map(()=>''),'embedded newline\n'+isin+';not a real row'].map(quote).join(';');
  const csv=[header.join(';'),other,row,...(extra.double?[row]:[])].join('\r\n')+'\r\n';
  await fs.writeFile(path.join(exportsDirectory,name),csv);
  await fs.writeFile(path.join(receipts,'receipt.json'),JSON.stringify({
    ok:true,id,righe:(extra.double?3:2)+(extra.extraCount||0),csvBytes:Buffer.byteLength(csv)
  }));
  const options={exportsDirectory,destination:path.join(temp,'venues.json'),products:[{isin:cryptoIsin}],now};
  return {temp,options};
}

test('mappa verificata per ISIN, quotazioni EUR e timestamp di origine con CSV multilinea',async t=>{
  const {temp,options}=await scenario();t.after(()=>fs.rm(temp,{recursive:true,force:true}));
  const first=await deriveAccountVenues(options), r=first.rows[isin];
  assert.equal(first.completedRows,2);
  assert.equal(r.exchange,'TIB');assert.equal(r.requestId,isin+'.TIB');assert.equal(r.asOf,now-122000);
  assert.deepEqual(await deriveAccountVenues({...options,now:now+60_000}),first);
  const out=await deriveAccountVenues({...options,now:now+86400001});
  assert.deepEqual(out.rows,{});
});

test('valute o identità diverse e orari futuri escludono lo strumento', async t=>{
  for(const changes of [{askCurrency:'USD'},{'currencyEvidence.bid.currency':'USD'},{requestId:isin+'.LSX'},
    {askAt:now+500000},{retrievedAt:now-86400001},{bid:'101'}]) {
    const {temp,options}=await scenario(changes);t.after(()=>fs.rm(temp,{recursive:true,force:true}));
    assert.deepEqual((await deriveAccountVenues(options)).rows,{});
  }
});

test('il portafoglio può documentare la rotta di un’azione senza modificare il filtro ETF del monitor tattico',async t=>{
  const {temp,options}=await scenario({},{assetType:'Stock'});t.after(()=>fs.rm(temp,{recursive:true,force:true}));
  assert.deepEqual((await deriveAccountVenues(options)).rows,{});
  assert.equal((await deriveAccountVenues({...options,includeStocks:true})).rows[isin].exchange,'TIB');
  assert.deepEqual((await deriveAccountVenues(options)).rows,{});
});

test('la rotta crypto richiede abilitazione esplicita e non altera il monitor ETF',async t=>{
  const crypto='XF000BTC0017';
  const {temp,options}=await scenario({}, {assetType:'crypto',isin:crypto});
  t.after(()=>fs.rm(temp,{recursive:true,force:true}));
  assert.deepEqual((await deriveAccountVenues(options)).rows,{});
  assert.equal((await deriveAccountVenues({...options,includeCrypto:true})).rows[crypto].exchange,'TIB');
  assert.deepEqual((await deriveAccountVenues(options)).rows,{});
});

test('ricevuta incoerente e ISIN duplicati non sostituiscono le prove',async t=>{
  for(const params of [{extraCount:1},{double:true}]){
    const {temp,options}=await scenario({},params);t.after(()=>fs.rm(temp,{recursive:true,force:true}));
    await assert.rejects(deriveAccountVenues(options),/incomplete_broker_csv|duplicate_broker_isin/);
    await assert.rejects(fs.access(options.destination),{code:'ENOENT'});
  }
});
