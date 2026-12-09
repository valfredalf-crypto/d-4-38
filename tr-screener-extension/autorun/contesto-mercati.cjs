'use strict';
// Public RSS only. No account data, no orders, no quantitative forecast signal.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const https = require('node:https');
const VERSION = 'official-market-context-2026-12-09.1';
const SOURCES = [
  {id:'ECB', name:'European Central Bank', category:'central_bank_primary', url:'https://www.ecb.europa.eu/rss/press.html', hosts:['www.ecb.europa.eu','ecb.europa.eu'], required:true},
  {id:'FED', name:'Federal Reserve Board', category:'central_bank_primary', url:'https://www.federalreserve.gov/feeds/press_all.xml', hosts:['www.federalreserve.gov','federalreserve.gov'], required:true},
  {id:'BOE', name:'Bank of England', category:'central_bank_primary', url:'https://www.bankofengland.co.uk/rss/news', hosts:['www.bankofengland.co.uk','bankofengland.co.uk'], required:false}
];
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const iso = t => new Date(t).toISOString();
function entities(text) {
  const named = {amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '};
  return String(text).replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (s,n) => {
    if(n[0] !== '#')return named[n.toLowerCase()] ?? s;
    const cp = /^#x/i.test(n) ? parseInt(n.slice(2),16) : Number(n.slice(1));
    return cp>0 && cp<=0x10ffff && !(cp>=0xd800 && cp<=0xdfff) ? String.fromCodePoint(cp) : s;
  });
}
function plain(s) { return entities(String(s).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,'$1').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,' ').replace(/<[^>]*>/g,' ')).replace(/\s+/g,' ').trim(); }
function tag(block,name) { const m=block.match(new RegExp('<'+name+'(?:\\s[^>]*)?>([\\s\\S]*?)<\\/'+name+'>','i'));return m?plain(m[1]):null; }
function officialUrl(value,source) {
  try { const u=new URL(value);return u.protocol==='https:' && !u.username && !u.password && source.hosts.includes(u.hostname.toLowerCase()) ? u.href : null; } catch{return null;}
}
function parseFeed(bytes, source, asOfMs, days=7) {
  const xml=bytes.toString('utf8');
  if(!/<(?:rss|feed)\b/i.test(xml)) throw Error('Response is not RSS/Atom XML');
  // Do not process DTDs or external entities. This parser never resolves references.
  if(/<!DOCTYPE|<!ENTITY/i.test(xml)) throw Error('DTD/entity declarations not accepted');
  const chunks=[...xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi),...xml.matchAll(/<entry(?:\s[^>]*)?>([\s\S]*?)<\/entry>/gi)];
  const excluded={missingDate:0,invalidDate:0,future:0,olderThanWindow:0,untrustedLink:0,missingTitle:0,duplicate:0};
  const rows=[], seen=new Set(), from=asOfMs-days*86400000;
  for(const [,block] of chunks) {
    const rawDate=tag(block,'pubDate') || tag(block,'published') || tag(block,'dc:date');
    if(!rawDate){excluded.missingDate++;continue;}
    // Explicit publication timezone required. A retrieval/update timestamp is not publication.
    if(!/(?:GMT|UTC|[+-]\d{4}|[+-]\d{2}:\d{2}|Z)\s*$/i.test(rawDate)){excluded.invalidDate++;continue;}
    const publishedMs=Date.parse(rawDate);
    if(!Number.isFinite(publishedMs)){excluded.invalidDate++;continue;}
    if(publishedMs>asOfMs){excluded.future++;continue;}
    if(publishedMs<from){excluded.olderThanWindow++;continue;}
    let link=tag(block,'link');
    if(!link){const m=block.match(/<link\b[^>]*\bhref=["']([^"']+)["'][^>]*\/?\s*>/i);link=m?entities(m[1]):null;}
    const url=officialUrl(link,source);
    if(!url){excluded.untrustedLink++;continue;}
    const title=tag(block,'title');if(!title){excluded.missingTitle++;continue;}
    const id=sha(Buffer.from(source.id+'\n'+url+'\n'+iso(publishedMs)));
    if(seen.has(id)){excluded.duplicate++;continue;}seen.add(id);
    rows.push({id,sourceId:source.id,sourceName:source.name,sourceCategory:source.category,status:'official_publication_observed',publishedAt:iso(publishedMs),publishedAtRaw:rawDate,title,url,summary:(tag(block,'description')||tag(block,'summary')||'').slice(0,4000),feedUrl:source.url,feedSHA256:sha(bytes),numericSignalWeight:null,predictiveCalibration:'not_performed'});
  }
  return {articles:rows,itemsInFeed:chunks.length,excluded};
}
function getPublic(source, url=source.url, redirects=0) {
  return new Promise((resolve,reject)=>{
    if(!officialUrl(url,source))return reject(Error('Redirect outside official allowed hosts'));
    const req=https.get(url,{headers:{'User-Agent':'Market data quality check. RSS reader','Accept':'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9'},timeout:15000},res=>{
      if([301,302,303,307,308].includes(res.statusCode)){
        res.resume();if(redirects>=3||!res.headers.location)return reject(Error('Too many/invalid redirects'));
        return getPublic(source,new URL(res.headers.location,url).href,redirects+1).then(resolve,reject);
      }
      const chunks=[];let size=0;
      res.on('data',b=>{size+=b.length;if(size>4*1024*1024){req.destroy(Error('Feed exceeds 4MiB'));return;}chunks.push(b);});
      res.on('error',reject);res.on('end',()=>resolve({url,status:res.statusCode,headers:{contentType:res.headers['content-type']||null,serverDate:res.headers.date||null,etag:res.headers.etag||null,lastModified:res.headers['last-modified']||null},bytes:Buffer.concat(chunks)}));
    });
    const deadline=setTimeout(()=>req.destroy(Error('Total HTTP deadline after 20s')),20000);
    req.on('close',()=>clearTimeout(deadline));
    req.on('timeout',()=>req.destroy(Error('HTTP timeout after 15s')));req.on('error',reject);
  });
}
const csvCell=v=>{let s=v===null||v===undefined?'':String(v);if(/^[=+@-]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';};
function csv(rows) {
  const keys=['sourceId','sourceName','sourceCategory','status','publishedAt','publishedAtRaw','title','url','summary','retrievedAt','asOf','feedUrl','feedSHA256','numericSignalWeight','predictiveCalibration'];
  return '\ufeff'+keys.map(csvCell).join(';')+'\r\n'+rows.map(r=>keys.map(k=>csvCell(r[k])).join(';')).join('\r\n')+'\r\n';
}
async function run({outDir,asOfMs=Date.now(),days=7,sources=SOURCES,fetcher=getPublic}={}) {
  if(!outDir||!Number.isFinite(asOfMs)||days!==7)throw Error('Valid output directory/as-of and 7-day window required');
  const started=Date.now(), stamp=iso(started).replace(/[:.]/g,'-'), runDir=path.join(outDir,'snapshot-'+stamp+'-'+crypto.randomBytes(3).toString('hex'));
  fs.mkdirSync(runDir,{recursive:true});const reports=[],articles=[];
  async function one(s){
    const begin=Date.now();let response;
    try{
      response=await fetcher(s);const at=Date.now(),hash=sha(response.bytes),rawFile=s.id+'.response';fs.writeFileSync(path.join(runDir,rawFile),response.bytes,{flag:'wx'});
      const common={id:s.id,name:s.name,category:s.category,required:s.required,requestedUrl:s.url,responseUrl:response.url,startedAt:iso(begin),retrievedAt:iso(at),httpStatus:response.status,headers:response.headers,bytes:response.bytes.length,sha256:hash,rawFile};
      if(response.status!==200){reports.push({...common,status:'unavailable',error:'HTTP '+response.status,retried:false});return;}
      const parsed=parseFeed(response.bytes,s,asOfMs,days);
      articles.push(...parsed.articles.map(a=>({...a,retrievedAt:iso(at),asOf:iso(asOfMs)})));
      reports.push({...common,status:'ok',itemsInFeed:parsed.itemsInFeed,accepted:parsed.articles.length,excluded:parsed.excluded});
    }catch(error){reports.push({id:s.id,name:s.name,required:s.required,requestedUrl:s.url,status:'unavailable',retrievedAt:iso(Date.now()),error:String(error.message||error),retried:false,responseSHA256:response?sha(response.bytes):null});}
  }
  // At most two public requests concurrently; no retries of denied/rate-limited sources.
  for(let i=0;i<sources.length;i+=2)await Promise.all(sources.slice(i,i+2).map(one));
  articles.sort((a,b)=>b.publishedAt.localeCompare(a.publishedAt)||a.sourceId.localeCompare(b.sourceId)||a.url.localeCompare(b.url));
  reports.sort((a,b)=>a.id.localeCompare(b.id));
  const report={version:VERSION,scriptSHA256:sha(fs.readFileSync(__filename)),startedAt:iso(started),completedAt:iso(Date.now()),asOf:iso(asOfMs),windowStart:iso(asOfMs-days*86400000),windowDays:days,status:reports.some(s=>s.required&&s.status!=='ok')?'partial':'ok',articleCount:articles.length,sources:reports,articles,numericIntegration:false,numericSignalWeight:null,limits:['Official publication/source provenance verified, not investment forecasting power.','Publication time comes from feed, not retrieval time; undated/future items excluded.','No article-body fetch, causal market impact analysis, rumour classifier or numeric alpha.','Feed may expose only recent items; a 7-day filter does not prove complete publication coverage.','Unavailable sources recorded explicitly; no retries or access bypass.']};
  const text=JSON.stringify(report,null,2);fs.writeFileSync(path.join(runDir,'contesto-mercati.json'),text,{flag:'wx'});fs.writeFileSync(path.join(runDir,'contesto-mercati.csv'),csv(articles),{flag:'wx'});
  const pointer={version:VERSION,status:report.status,asOf:report.asOf,completedAt:report.completedAt,articleCount:articles.length,runDir,json:path.join(runDir,'contesto-mercati.json'),csv:path.join(runDir,'contesto-mercati.csv'),jsonSHA256:sha(Buffer.from(text)),numericIntegration:false};
  const tmp=path.join(outDir,'latest.'+process.pid+'.tmp');fs.writeFileSync(tmp,JSON.stringify(pointer,null,2));fs.renameSync(tmp,path.join(outDir,'latest.json'));
  return {report,pointer};
}
module.exports={VERSION,SOURCES,parseFeed,officialUrl,csv,run};
if(require.main===module){
  const args=process.argv.slice(2);let outDir=path.join(__dirname,'verifiche-codex','contesto-mercati'),asOfMs=Date.now();
  for(let i=0;i<args.length;i++){if(args[i]==='--out')outDir=path.resolve(args[++i]);else if(args[i]==='--as-of')asOfMs=Date.parse(args[++i]);else throw Error('Unknown argument '+args[i]);}
  run({outDir,asOfMs}).then(({report,pointer})=>{console.log(JSON.stringify({...pointer,sources:report.sources.map(s=>({id:s.id,status:s.status,httpStatus:s.httpStatus,accepted:s.accepted,error:s.error}))}));process.exitCode=report.status==='ok'?0:2;}).catch(e=>{console.error(e.message);process.exitCode=1;});
}
