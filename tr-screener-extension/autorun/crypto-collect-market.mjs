/** Separate, read-only Trade Republic crypto book collector. No account route means no signal. */
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {Wire,accountRoute,listedVenue,sessionForQuote} from './collect-market.mjs';
import {deriveAccountVenues} from './tactical-account-venues.mjs';

const here=path.dirname(fileURLToPath(import.meta.url));
const socket='wss://api.traderepublic.com/';
const positive=x=>typeof x==='number'&&Number.isFinite(x)&&x>0;
const stamp=x=>Number.isSafeInteger(x)&&x>1e12;
const sha=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
export function validCryptoId(id){
  // Trade Republic also uses valid XF identifiers such as XF0RENDER015 and
  // XF00MELANIA2. The native search classification, not XF000, proves crypto.
  if(typeof id!=='string'||!/^XF[A-Z0-9]{9}\d$/.test(id))return false;
  const digits=Array.from(id,c=>c>='A'?String(c.charCodeAt(0)-55):c).join('');
  let total=0;for(let i=digits.length-1,k=1;i>=0;i--,k=3-k){const n=Number(digits[i])*k;total+=n>9?n-9:n;}
  return total%10===0;
}
const strictCurrency=(x)=>x?.currencyId??(typeof x?.currency==='object'?x.currency?.id:x?.currency);

/** Paged native search; a partial page or identity mismatch cannot silently become the universe. */
export async function cryptoCatalog(wire){
  const rows=new Map(),pages=new Set();
  for(let page=1;page<=6;page++){
    const response=await wire.get({type:'neonSearch',data:{q:'',page,pageSize:50,filter:[{key:'type',value:'crypto'},{key:'jurisdiction',value:'IT'}]}});
    if(!Array.isArray(response?.results))throw Error('crypto_catalog_unverified');
    if(!response.results.length)return [...rows.values()];
    const signature=response.results.map(r=>String(r?.isin||'')).join('|');
    if(pages.has(signature))throw Error('crypto_catalog_repeated_page');pages.add(signature);
    for(const row of response.results){
      const id=row?.isin;
      // Native neonSearch returns type:'instrument' for crypto; the actual asset
      // classification is carried by both instrumentCategory and instrumentType.
      if(!validCryptoId(id)||row.type!=='instrument'||row.instrumentCategory!=='crypto'||
         row.instrumentType!=='crypto'||
         row.assetType&&String(row.assetType).toLowerCase()!=='crypto')throw Error('crypto_catalog_identity_conflict');
      if(rows.has(id))throw Error('crypto_catalog_duplicate_id');
      rows.set(id,{isin:id,name:String(row.name||row.shortName||id).slice(0,100),assetType:'crypto',
        source:'Trade Republic neonSearch crypto IT',sourceUrl:socket});
    }
  }
  throw Error('crypto_catalog_page_limit');
}

/** Optional sizes remain null; an absent size is never a zero-depth book. */
export function cryptoQuoteRow(product,listing,session,ticker,receivedAt){
  const id=product?.isin,exchange=listing?.exchangeId;
  const statedExchanges=[ticker?.exchangeId,ticker?.exchange].filter(x=>x!==undefined&&x!==null);
  if(!validCryptoId(id)||listing?.currency?.id!=='EUR'||!session?.open||
     session.openBasis!=='native_intraday_session_and_realtime_book'||
     !stamp(session.sessionClose)||session.sessionClose<=receivedAt+60000||
     statedExchanges.some(x=>(typeof x==='object'?x?.id:x)!==exchange)||
     ticker?.qualityId!=='realtime'||
     [ticker,ticker.bid,ticker.ask].some(x=>strictCurrency(x)&&strictCurrency(x)!=='EUR'))
    throw Error('crypto_book_identity_or_quality_unverified');
  const bid=Number(ticker.bid?.price),ask=Number(ticker.ask?.price),bidAt=ticker.bid?.time,askAt=ticker.ask?.time;
  if(!positive(bid)||!positive(ask)||ask<bid||![bidAt,askAt].every(t=>stamp(t)&&t<=receivedAt&&receivedAt-t<45000)||
     Math.abs(bidAt-askAt)>30000)throw Error('crypto_book_stale_or_invalid');
  const bidSize=Number(ticker.bid?.size),askSize=Number(ticker.ask?.size);
  const nativeBidDepth=Number(ticker.bid?.depthEUR),nativeAskDepth=Number(ticker.ask?.depthEUR);
  const hasNativeDepth=positive(bidSize)&&positive(askSize)&&positive(nativeBidDepth)&&positive(nativeAskDepth);
  if(hasNativeDepth&&(Math.abs(bid*bidSize-nativeBidDepth)>Math.max(.01,nativeBidDepth*1e-6)||
    Math.abs(ask*askSize-nativeAskDepth)>Math.max(.01,nativeAskDepth*1e-6)))
    throw Error('crypto_native_depth_unit_conflict');
  // A quoted size alone has no verified unit. Never manufacture EUR depth from it.
  const depth=hasNativeDepth?
    {bidSize,askSize,bidDepthEUR:nativeBidDepth,askDepthEUR:nativeAskDepth,depthBasis:'native_eur_depth'}:
    {bidSize:null,askSize:null,bidDepthEUR:null,askDepthEUR:null,depthBasis:null};
  return {isin:id,name:product.name,assetType:'crypto',currency:'EUR',exchange,bid,ask,bidAt,askAt,...depth,
    receivedAt,marketOpen:true,open:true,quality:'realtime',qualityId:'realtime',source:'Trade Republic ticker',
    sourceUrl:socket,requestId:id+'.'+exchange,rawSha256:sha(ticker),
    openBasis:session.openBasis,sessionClose:session.sessionClose,sessionLastBar:session.sessionLastBar};
}

async function atomicJson(file,value){
  await fs.mkdir(path.dirname(file),{recursive:true,mode:0o700});
  const tmp=file+'.'+randomUUID()+'.tmp';
  try{await fs.writeFile(tmp,JSON.stringify(value),{mode:0o600});await fs.rename(tmp,file);}
  finally{await fs.rm(tmp,{force:true});}
}

export async function collectCrypto({output,exportsDirectory,wireFactory=()=>new Wire(),now=()=>Date.now()}={}){
  if(!output||!exportsDirectory)throw Error('crypto_paths_required');
  const started=now(),errors={},rows={};let wire,catalog=[],venues={rows:{}},failure=null;
  try{
    wire=wireFactory();await wire.ready();catalog=await cryptoCatalog(wire);
    if(!catalog.length)throw Error('crypto_catalog_empty');
    await fs.mkdir(output,{recursive:true,mode:0o700});
    venues=await deriveAccountVenues({exportsDirectory,destination:path.join(output,'account-venues.json'),
      products:catalog,now:now(),includeCrypto:true});
    const eligible=catalog.filter(p=>venues.rows?.[p.isin]);
    let cursor=0;
    async function worker(){
      while(cursor<eligible.length){
        const product=eligible[cursor++],id=product.isin;
        if(now()-started>38000){errors[id]='collector_deadline';continue;}
        try{
          const route=accountRoute(id,venues.rows[id],now());
          const listing=listedVenue(id,route,await wire.get({type:'instrument',id}));
          const requestId=id+'.'+listing.exchangeId;
          const [ticker,sessionRaw]=await Promise.all([
            wire.get({type:'ticker',id:requestId}),
            wire.get({type:'aggregateHistoryLight',range:'1d',id:requestId})]);
          const receivedAt=now(),session=sessionForQuote(listing,sessionRaw,ticker,receivedAt);
          rows[id]=cryptoQuoteRow(product,listing,session,ticker,receivedAt);
        }catch(e){errors[id]=String(e?.message||e).slice(0,80);}
      }
    }
    await Promise.all(Array.from({length:Math.min(4,eligible.length)},worker));
  }catch(e){failure=String(e?.message||e).slice(0,80);}
  finally{wire?.close();}
  const asOfMs=now(),header={schema:1,generation:started,asOfMs,asOf:new Date(asOfMs).toISOString(),
    requested:catalog.length,routeCount:Object.keys(venues.rows||{}).length};
  const live={...header,source:'Trade Republic ticker',rows,errors};
  const status={...header,withBook:Object.keys(rows).length,missingDepth:Object.values(rows).filter(r=>r.bidSize===null).length,
    catalogVerified:!failure,catalogCount:catalog.length,blocked:failure||
      (!Object.keys(venues.rows||{}).length?'no_authenticated_crypto_routes':
       !Object.keys(rows).length?'no_verified_realtime_crypto_books':null),errors};
  await atomicJson(path.join(output,'live.json'),live);
  await atomicJson(path.join(output,'market-status.json'),status);
  await atomicJson(path.join(output,'catalog.json'),{...header,source:'Trade Republic neonSearch crypto IT',rows:catalog});
  return status;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  const root=process.env.TR_LIVE||'C:/Users/utente/Documents/TR-Screener-Autorun/push';
  const output=process.env.TR_CRYPTO_DATA||path.join(root,'data','cache','crypto-tactical');
  const exportsDirectory=process.env.TR_EXPORTS||path.resolve(root,'..','esportazioni');
  const result=await collectCrypto({output,exportsDirectory});
  console.log(JSON.stringify({status:result.blocked?'blocked':'completed',asOf:result.asOf,requested:result.requested,
    routeCount:result.routeCount,withBook:result.withBook,missingDepth:result.missingDepth,reason:result.blocked}));
  if(result.blocked&&result.blocked!=='no_authenticated_crypto_routes')process.exitCode=1;
}
