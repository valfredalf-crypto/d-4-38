// Supplementary public information for the private portfolio review. No broker session or credentials.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import officialFeeds from './contesto-mercati.cjs';

const DAY = 86400000;
const SEC = {US29084Q1004: {cik:105634, ticker:'EME', name:'EMCOR Group, Inc.'}};
const allowed = new Set(['www.ecb.europa.eu','www.federalreserve.gov','data.sec.gov','www.borsaitaliana.it','query1.finance.yahoo.com']);
const romeClock = new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Rome',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
const validIsin = id => typeof id==='string' && /^[A-Z]{2}[A-Z0-9]{9}\d$/.test(id);
const dateID = at => new Date(at).toISOString().slice(0,10);
const clean = s => String(s||'').replace(/<[^>]+>/g,' ').replace(/&nbsp;|&#160;|\u00a0/g,' ').replace(/&amp;/g,'&').replace(/\s+/g,' ').trim();
const hash = b => createHash('sha256').update(b).digest('hex');
const cashNumber = text => /^\d+(?:\.\d{3})*(?:,\d+)?$/.test(text) ? Number(text.replace(/\./g,'').replace(',','.')) : NaN;

async function readHttps(url,signal){
  const origin=new URL(url);
  if(origin.protocol!=='https:' || origin.port || !allowed.has(origin.hostname))throw Error('Origine non prevista');
  const r=await fetch(url,{signal,redirect:'error',headers:{Accept:'*/*','User-Agent':'Portfolio context reader (public sources)'}});
  if(!r.ok || !r.body)throw Error('HTTP '+r.status);
  const reader=r.body.getReader(),pieces=[];let size=0;
  try{
    for(;;){
      const {value,done}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>2e6){await reader.cancel();throw Error('Risposta oltre 2 MB');}
      pieces.push(Buffer.from(value));
    }
  }finally{reader.releaseLock();}
  return Buffer.concat(pieces);
}

function asRomeTimestamp(date,clock) {
  const dm=/^(\d{2})\/(\d{2})\/(\d{2})$/.exec(date),tm=/^(\d{2})[.:](\d{2})[.:](\d{2})$/.exec(clock);
  if(!dm || !tm)return NaN;
  const expected=dm[1]+'/'+dm[2]+'/20'+dm[3]+', '+tm.slice(1).join(':');
  const wall=Date.UTC(2000+Number(dm[3]),Number(dm[2])-1,Number(dm[1]),Number(tm[1]),Number(tm[2]),Number(tm[3]));
  const candidates=[1,2].map(offset=>wall-offset*36e5).filter(t=>romeClock.format(t)===expected);
  return candidates.length===1 ? candidates[0] : NaN;
}

export function borsaReference(body,isin,asOf){
  const fields=Object.create(null),s=body.toString('utf8');
  for(const match of s.matchAll(/<tr\b[^>]*>\s*<td\b[^>]*>([\s\S]*?)<\/td>\s*<td\b[^>]*>([\s\S]*?)<\/td>\s*<\/tr>/gi)){
    const key=clean(match[1]);
    if(Object.hasOwn(fields,key))fields[key]=null;
    else fields[key]=clean(match[2]);
  }
  if(fields['Codice Isin']!==isin || !/^[A-Z0-9]{1,12}$/.test(fields['Codice Alfanumerico']||''))throw Error('Identità di Borsa non verificata');
  const m=/^([\d.,]+)\s*-\s*(\d{2}\/\d{2}\/\d{2})\s+(\d{2}[.:]\d{2}[.:]\d{2})$/.exec(fields['Prezzo di riferimento']||'');
  if(!m)throw Error('Prezzo di riferimento con data assente');
  const at=asRomeTimestamp(m[2],m[3]),price=cashNumber(m[1]);
  if(!Number.isFinite(at)||at>asOf||asOf-at>7*DAY||!(price>0&&Number.isFinite(price)))throw Error('Prezzo non valido o datato oltre 7 giorni');
  return {at,price,ticker:fields['Codice Alfanumerico']};
}

export function milanCorroboration(ref,data,asOf) {
  const m=data?.chart?.result?.[0]?.meta;
  if(!m || m.symbol!==ref.ticker+'.MI' || m.instrumentType!=='ETF' || m.exchangeName!=='MIL' || m.currency!=='EUR')return null;
  const at=Number(m.regularMarketTime)*1000,price=m.regularMarketPrice;
  if(!Number.isFinite(at)||at>asOf||!(price>0&&Number.isFinite(price))||romeClock.format(at).slice(0,10)!==romeClock.format(ref.at).slice(0,10))return null;
  return {source:'Yahoo Finance',url:'https://finance.yahoo.com/quote/'+m.symbol+'/',observedAt:at,price,currency:'EUR',
    relativeDifferencePct:(price/ref.price-1)*100,matchingPrice:Math.abs(price-ref.price)<=Math.max(1e-7,ref.price*1e-7),comparison:'ultimo prezzo contro riferimento della stessa seduta e quotazione a Milano'};
}

export function filings(bytes,isin,asOf){
  const id=SEC[isin],data=JSON.parse(bytes);
  if(!id || Number(data.cik)!==id.cik || !data.tickers?.includes(id.ticker) || data.name!==id.name)throw Error('Identità SEC non corrispondente');
  const recent=data.filings?.recent;
  if(!Array.isArray(recent?.accessionNumber))throw Error('Elenco depositi SEC assente');
  const items=[];
  recent.accessionNumber.forEach((acc,i)=>{
    const form=recent.form?.[i],dt=recent.acceptanceDateTime?.[i],at=Date.parse(dt),primary=recent.primaryDocument?.[i];
    if(!['8-K','8-K/A','10-Q','10-Q/A','10-K','10-K/A','6-K','20-F','20-F/A'].includes(form)||!Number.isFinite(at)||at>asOf||asOf-at>7*DAY||
        !/^\d{10}-\d{2}-\d{6}$/.test(acc)||!/^[-\w.]+\.html?$/i.test(primary))return;
    items.push({source:'SEC EDGAR',title:id.name+' · deposito '+form,url:'https://www.sec.gov/Archives/edgar/data/'+id.cik+'/'+acc.replaceAll('-','')+'/'+primary,
      publishedAt:new Date(at).toISOString(),scope:'strumento',isin});
  });
  return {items:items.sort((a,b)=>Date.parse(b.publishedAt)-Date.parse(a.publishedAt)).slice(0,2)};
}

async function collect(positions,asOf,fetcher){
  const signal=AbortSignal.timeout(7700),sources=[],items=[],observations=[];
  const perform=async(label,url,fn)=>{
    try{
      const body=await fetcher(url,signal);
      const output=await fn(body);
      const record={source:label,url,status:'ok',contentSHA256:hash(body)};
      if(output?.items){record.eligibleArticles=output.items.length;items.push(...output.items);}
      if(output?.obs)observations.push(output.obs);
      if(output?.note)record.note=output.note;
      sources.push(record);
    }catch(e){sources.push({source:label,url,status:'unavailable',reason:String(e.message).slice(0,115)});}
  };
  const jobs=officialFeeds.SOURCES.filter(r=>['ECB','FED'].includes(r.id)).map(s=>perform(s.id,s.url,b=>{
    const {articles}=officialFeeds.parseFeed(b,s,asOf);
    const rec=articles.sort((a,b)=>Date.parse(b.publishedAt)-Date.parse(a.publishedAt)).slice(0,2);
    return {items:rec.map(a=>({title:a.title,source:a.sourceName,url:a.url,publishedAt:a.publishedAt,scope:'macro'}))};
  }));
  const fxUrl='https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml';
  jobs.push(perform('BCE EUR/USD',fxUrl,b=>{
    const text=b.toString('utf8'),day=/<Cube time=['"](\d{4}-\d{2}-\d{2})['"]>/.exec(text)?.[1],rate=Number(/<Cube currency=['"]USD['"] rate=['"]([\d.]+)['"]\s*\/>/.exec(text)?.[1]);
    if(!day||!Number.isFinite(rate)||rate<=0||day>dateID(asOf)||Date.parse(day)<asOf-7*DAY)throw Error('Fixing EUR/USD non recente');
    return {obs:{kind:'fx_reference',source:'European Central Bank',scope:'macro',date:day,baseCurrency:'EUR',quoteCurrency:'USD',value:rate,url:fxUrl,executable:false}};
  }));
  const ids=[...new Set(positions.map(p=>p?.isin||p?.id).filter(validIsin))],selected=ids.slice(0,12);
  for(const isin of selected){
    const position=positions.find(p=>(p.isin||p.id)===isin);
    if(SEC[isin]){
      const u='https://data.sec.gov/submissions/CIK'+String(SEC[isin].cik).padStart(10,'0')+'.json';
      jobs.push(perform('SEC EDGAR '+SEC[isin].ticker,u,b=>filings(b,isin,asOf)));
      continue;
    }
    if(['stock','crypto'].includes(position?.type||position?.assetType)){sources.push({source:'Notizie emittente',isin,status:'unmapped'});continue;}
    const url='https://www.borsaitaliana.it/borsa/etf/scheda/'+isin+'-ETFP.html?lang=it';
    jobs.push(perform('Borsa Italiana '+isin,url,async b=>{
      const ref=borsaReference(b,isin,asOf);
      const external='https://query1.finance.yahoo.com/v8/finance/chart/'+ref.ticker+'.MI?interval=1d&range=5d';
      let check=null;
      await perform('Yahoo Finance '+ref.ticker+'.MI',external,async q=>{
        check=milanCorroboration(ref,JSON.parse(q),asOf);
        if(!check)throw Error('Simbolo, sede, valuta o seduta non confermati');
      });
      return {obs:{kind:'venue_reference',venue:'ETFplus Milano',source:'Borsa Italiana',scope:'strumento',isin,symbol:ref.ticker,
        value:ref.price,currency:check?.currency||null,observedAt:ref.at,url,corroboration:check,executable:false,comparableToTib:false}};
    }));
  }
  await Promise.all(jobs);
  items.sort((a,b)=>Date.parse(b.publishedAt)-Date.parse(a.publishedAt)||a.url.localeCompare(b.url));
  sources.sort((a,b)=>a.source.localeCompare(b.source));
  observations.sort((a,b)=>(a.isin||'').localeCompare(b.isin||''));
  return {version:2,checkedAt:asOf,items,observations,sources,coverage:{holdingsRequested:ids.length,holdingsChecked:selected.length,
    primaryFeedsOk:sources.filter(s=>['ECB','FED'].includes(s.source)&&s.status==='ok').length,
    corroboratedMilanReferences:observations.filter(r=>r.kind==='venue_reference'&&r.corroboration?.matchingPrice).length},
    status:sources.every(s=>s.status==='ok')?'ok':sources.some(s=>s.status==='ok')?'partial':'unavailable'};
}

export async function getReviewMarketContext({nativeRoot,positions=[],asOf=Date.now(),fetcher=readHttps}={}){
  if(!nativeRoot||!Array.isArray(positions)||!Number.isSafeInteger(asOf))throw Error('Richiesti directory, posizioni e ora di riferimento');
  const dir=path.join(nativeRoot,'push','data','cache','review-market-context'),key=hash([...new Set(positions.map(p=>p?.isin||p?.id).filter(validIsin))].sort().join('|')).slice(0,24);
  const file=path.join(dir,key+'.json');let cache;
  try{cache=JSON.parse(await fs.readFile(file,'utf8'));}catch{}
  if(cache?.version===2&&cache.status!=='unavailable'&&asOf>=cache.checkedAt&&asOf-cache.checkedAt<600000)return {...cache,reused:true};
  const report=await collect(positions,asOf,fetcher);
  if(report.status==='unavailable'&&cache && asOf>=cache.checkedAt&&asOf-cache.checkedAt<=DAY)
    return {...cache,status:'cached_after_failure',asOf,attempt:report.sources,reused:true};
  await fs.mkdir(dir,{recursive:true});const tmp=file+'.'+randomUUID()+'.tmp';
  try{await fs.writeFile(tmp,JSON.stringify(report),{mode:0o600});await fs.rename(tmp,file);}finally{await fs.rm(tmp,{force:true}).catch(()=>{});}
  return report;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const root=path.dirname(fileURLToPath(import.meta.url));
  const broker=JSON.parse(await fs.readFile(path.join(root,'mobile','private','portfolio-source.json'),'utf8'));
  const result=await getReviewMarketContext({nativeRoot:root,positions:broker.positions||[]});
  console.log(JSON.stringify({checkedAt:result.checkedAt,status:result.status,coverage:result.coverage,
    news:result.items.slice(0,3).map(i=>({source:i.source,publishedAt:i.publishedAt,title:i.title})),
    checks:result.sources.map(s=>({source:s.source,status:s.status,reason:s.reason}))}));
}
