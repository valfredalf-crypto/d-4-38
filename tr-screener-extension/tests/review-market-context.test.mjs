import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {borsaReference,milanCorroboration,filings,getReviewMarketContext} from '../autorun/review-market-context.mjs';

const at=Date.parse('2026-12-09T19:00:01Z');
const id='LU1829219390';
const fields=(a,b)=>'<tr><td>'+a+'</td><td>'+b+'</td></tr>';
function borsa(){
 return Buffer.from(fields('Codice Isin',id)+fields('Codice Alfanumerico','BNKE')+fields('Valuta di Denominazione','USD')+
   fields('Prezzo di riferimento','4,56&nbsp;-&nbsp;09/12/26&nbsp;17.55.00'));
}
function yahoo(patch={}){
 return {chart:{result:[{meta:{symbol:'BNKE.MI',instrumentType:'ETF',exchangeName:'MIL',currency:'EUR',regularMarketTime:Date.parse('2026-12-09T16:35:24Z')/1000,regularMarketPrice:4.56,...patch}}]}};
}
test('identity, source date, Rome timezone and currency must be verified independently',()=>{
 const r=borsaReference(borsa(),id,at);assert.equal(r.at,Date.parse('2026-12-09T16:55:00Z'));assert.equal(r.price,4.56);
 assert.throws(()=>borsaReference(borsa(),'IE00BP3QZB59',at));assert.throws(()=>borsaReference(borsa(),id,at-4*3600000));
 assert.throws(()=>borsaReference(Buffer.concat([borsa(),borsa()]),id,at));
 assert.equal(milanCorroboration(r,yahoo(),at).matchingPrice,true);assert.equal(milanCorroboration(r,yahoo({regularMarketPrice:5.56}),at).matchingPrice,false);
 for(const f of [{currency:'USD'},{exchangeName:'GER'},{instrumentType:'EQUITY'},{symbol:'BNK.MI'},{regularMarketTime:at/1000+86400}])
   assert.equal(milanCorroboration(r,yahoo(f),at),null);
});
test('only verified issuer, recent accepted disclosure and safe primary document are included',()=>{
 const recent={form:['8-K','4','10-Q'],accessionNumber:Array(3).fill('0000105634-26-000123'),
   acceptanceDateTime:Array(3).fill('2026-12-09T12:00:00Z'),primaryDocument:['eme8k.htm','x.htm','../file.htm']};
 const source={cik:'0000105634',tickers:['EME'],name:'EMCOR Group, Inc.',filings:{recent}};
 const f=filings(Buffer.from(JSON.stringify(source)),'US29084Q1004',at);assert.equal(f.items.length,1);
 assert.equal(f.items[0].isin,'US29084Q1004');assert.match(f.items[0].url,/sec.gov\/Archives\/edgar\/data\/105634/);
 assert.throws(()=>filings(Buffer.from(JSON.stringify({...source,tickers:['OTHER']})),'US29084Q1004',at));
});
test('source failures remain visible, official dated news stays separate from executable quotes, cache retains verification time',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'tr-review-context-'));
 try{
  let n=0;const feed='<rss><channel><item><title>Fed statement</title><link>https://www.federalreserve.gov/current.htm</link><pubDate>Wed, 9 Dec 2026 19:00:00 GMT</pubDate></item></channel></rss>';
  const fetcher=async url=>{n++;if(url.includes('federalreserve'))return Buffer.from(feed);if(url.includes('borsaitaliana'))return borsa();if(url.includes('yahoo'))return Buffer.from(JSON.stringify(yahoo()));throw Error('offline fixture');};
  const options={nativeRoot:dir,positions:[{id}],asOf:at,fetcher};
  const result=await getReviewMarketContext(options);assert.equal(result.status,'partial');assert.equal(result.items[0].scope,'macro');assert.equal(result.observations[0].executable,false);assert.equal(result.observations[0].comparableToTib,false);assert.equal(result.coverage.corroboratedMilanReferences,1);
  const performed=n;const cached=await getReviewMarketContext({...options,asOf:at+5000});assert.equal(cached.reused,true);assert.equal(cached.checkedAt,at);assert.equal(n,performed);
  const fallback=await getReviewMarketContext({...options,asOf:at+650000,fetcher:async()=>{throw Error('all down');}});assert.equal(fallback.status,'cached_after_failure');assert.equal(fallback.checkedAt,at);
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});
