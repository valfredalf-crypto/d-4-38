import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

const DAY = 86400000;
const filename = /^trade-republic-(exp-(\d{13})-[a-z0-9]+)\.csv$/;
const quoteFields = ['bid','ask','bidAt','askAt','retrievedAt','exchange','bidCurrency','askCurrency',
  'currencyEvidence.bid.currency','currencyEvidence.ask.currency','source','requestId'];
const required = ['isin','assetType',...quoteFields.map(field => 'liveExecutableQuote.'+field)];

function fields(line) {
  const values=[];
  let at=0;
  while (true) {
    let value='';
    if (line[at]==='"') {
      at++;
      let closed=false;
      while(at<line.length) {
        const next=line.indexOf('"',at);
        if(next<0)break;
        value+=line.slice(at,next);
        if(line[next+1]!=='"'){at=next+1;closed=true;break;}
        value+='"';at=next+2;
      }
      if(!closed || (at<line.length && line[at]!==';'))throw Error('invalid_broker_csv');
    } else {
      const end=line.indexOf(';',at);
      const stop=end<0?line.length:end;
      value=line.slice(at,stop);at=stop;
      if(value.includes('"'))throw Error('invalid_broker_csv');
    }
    values.push(value);
    if(at===line.length)return values;
    at++;
  }
}

function evidence(get, stamp, now, acceptedTypes) {
  if(!acceptedTypes.has(get('assetType').toUpperCase()))return null;
  const id=get('isin'),q=field=>get('liveExecutableQuote.'+field),venue=q('exchange');
  const times=['bidAt','askAt','retrievedAt'].map(key=>/^\d{13}$/.test(q(key))?Number(q(key)):NaN);
  const [bidAt,askAt,retrievedAt]=times;
  const num=key=>{const x=q(key);return /^\d+(?:[.,]\d+)?$/.test(x)?Number(x.replace(',','.')):NaN;};
  const bid=num('bid'),ask=num('ask');
  const asOf=Math.min(...times,stamp);
  if(!/^[A-Z0-9]{2,12}$/.test(venue) || q('requestId')!==id+'.'+venue || q('source')!=='Trade Republic ticker' ||
     !['bidCurrency','askCurrency','currencyEvidence.bid.currency','currencyEvidence.ask.currency'].every(key=>q(key)==='EUR') ||
     !times.every(Number.isSafeInteger) || !times.every(t=>t<=now && t<=stamp+120000) ||
     Math.max(bidAt,askAt)>retrievedAt+60000 || Math.abs(bidAt-askAt)>60000 || now-asOf>DAY ||
     !(bid>0 && ask>=bid))return null;
  return {exchange:venue,currency:'EUR',asOf,source:'authenticated_native_ticker_export',requestId:id+'.'+venue};
}

export async function deriveAccountVenues({exportsDirectory, destination, products, now=Date.now(), includeStocks=false, includeCrypto=false}) {
  const ids=new Set(products.map(product=>product.isin));
  const acceptedTypes=new Set(['ETF',...(includeStocks?['STOCK']:[]),...(includeCrypto?['CRYPTO']:[])]);
  const cohort=(includeCrypto?[...acceptedTypes].join(',')+':':includeStocks?'ETF,STOCK:':'')+[...ids].sort().join(',');
  const candidates=(await fs.readdir(exportsDirectory)).map(file=>filename.exec(file)).filter(Boolean)
    .sort((a,b)=>Number(b[2])-Number(a[2]));
  let input;
  for(const [name,id,ts] of candidates) {
    if(Number(ts)>now || now-Number(ts)>DAY)continue;
    let receipt;
    try{receipt=JSON.parse(await fs.readFile(path.join(exportsDirectory,'.partial-'+id,'receipt.json'),'utf8'));}
    catch(e){if(e.code==='ENOENT')continue;throw e;}
    if(!receipt.ok || receipt.id!==id || !Number.isSafeInteger(receipt.righe) || receipt.righe<=0)continue;
    const source=path.join(exportsDirectory,name);
    const stat=await fs.stat(source);
    if(!stat.isFile() || !Number.isSafeInteger(receipt.csvBytes) || stat.size!==receipt.csvBytes)continue;
    input={source,id,stamp:Number(ts),stat,receipt};
    break;
  }
  let saved=null;
  try{saved=JSON.parse(await fs.readFile(destination,'utf8'));}catch(e){if(e.code!=='ENOENT' && !(e instanceof SyntaxError))throw e;}
  const unchanged=input && saved?.schema===1 && saved.sourceId===input.id && saved.sourceBytes===input.stat.size &&
      saved.sourceMtime===input.stat.mtimeMs && saved.cohort===cohort && saved.completedRows===input.receipt.righe &&
      Object.values(saved.rows||{}).every(r=>Number.isSafeInteger(r.asOf)&&now>=r.asOf&&now-r.asOf<=DAY);
  if(unchanged)return saved;
  const record={schema:1,cohort,sourceId:input?.id||null,sourceBytes:input?.stat.size||0,
    sourceMtime:input?.stat.mtimeMs||null,checkedAt:now,completedRows:0,rows:{}};
  if(input) {
    const bytes=createReadStream(input.source), hash=createHash('sha256');
    bytes.on('data',chunk=>hash.update(chunk));
    const lines=createInterface({input:bytes,crlfDelay:Infinity});
    let header=null, positions=null, started=false, quoted=false, selected=false, fragments=[], chars=0;
    const seen=new Set();
    for await(const physicalLine of lines) {
      if(!started) {
        const first=physicalLine.slice(0,20).split(';')[0].replace(/^"([^"]+)"$/,'$1');
        selected=!header||ids.has(first);started=true;fragments=[];chars=0;
      }
      if(selected) {
        chars+=physicalLine.length;
        if(chars>16*1024*1024)throw Error('oversize_broker_csv_row');
        fragments.push(physicalLine);
      }
      // Escaped quotation marks come in pairs; parity carries across quoted physical lines.
      for(let index=physicalLine.indexOf('"');index!==-1;index=physicalLine.indexOf('"',index+1))quoted=!quoted;
      if(quoted)continue;
      started=false;
      if(!header) {
        header=fields(fragments.join('\n').replace(/^\uFEFF/,''));
        positions=new Map(header.map((value,i)=>[value,i]));
        if(header[0]!=='isin'||positions.size!==header.length||!required.every(k=>positions.has(k)))throw Error('unsupported_broker_csv');
        continue;
      }
      record.completedRows++;
      if(!selected)continue;
      const row=fields(fragments.join('\n'));
      if(row.length!==header.length)throw Error('bad_broker_csv_width');
      const get=key=>row[positions.get(key)],id=get('isin');
      if(seen.has(id))throw Error('duplicate_broker_isin');
      seen.add(id);
      const proof=evidence(get,input.stamp,now,acceptedTypes);
      if(proof)record.rows[id]=proof;
    }
    const after=await fs.stat(input.source);
    if(started || quoted || !header || record.completedRows!==input.receipt.righe ||
        after.size!==input.stat.size || after.mtimeMs!==input.stat.mtimeMs)throw Error('incomplete_broker_csv');
    record.csvSha256=hash.digest('hex');
  }
  const temp=destination+'.'+randomUUID()+'.tmp';
  try {
    await fs.writeFile(temp,JSON.stringify(record),{mode:0o600});await fs.rename(temp,destination);
  } finally {await fs.rm(temp,{force:true});}
  return record;
}
