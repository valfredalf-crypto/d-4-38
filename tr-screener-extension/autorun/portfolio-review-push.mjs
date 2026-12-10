import {loadStableGrowthContext,filterStableReview} from './stable-growth-filter.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {pathToFileURL} from 'node:url';
import {acquireCaptureLock,selectSegnaliTarget} from './mobile/segnali/mobile-sync.mjs';
import {alternativeText,sanitizeAlternative} from './observed-action.mjs';

const SLOT_MS=30*60000,MAX_BYTES=3000;
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const clean=(v,n)=>typeof v==='string'?Array.from(v.replace(/[\x00-\x09\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,' ').trim()).slice(0,n).join(''):'';
const finiteTime=v=>Number.isSafeInteger(v) && v>=1e12;
const fmt=new Intl.DateTimeFormat('it-IT',{timeZone:'Europe/Rome',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'});
const fileJSON=async f=>JSON.parse(await fs.readFile(f,'utf8'));

const periods=[7,365];
const labels={net:'netto',growth:'crescita',both:'netto e crescita'};
const screenNames=new Map([['etf selezione 2','ETF selezione 2'],['azioni selezione 2','Azioni selezione 2']]);
const money=new Intl.NumberFormat('it-IT',{style:'currency',currency:'EUR',maximumFractionDigits:2});
const decimal=new Intl.NumberFormat('it-IT',{maximumFractionDigits:2});
function normalizeOpportunities(value,asOf){
 const source=Array.isArray(value)?value:[];
 const out=[];
 for(const horizonDays of periods){
  const rows=source.filter(row=>row?.horizonDays===horizonDays);
  const seen=new Set();
  for(const row of rows){
   const metric=row.metric;
   if(!Object.hasOwn(labels,metric)||seen.has(metric)||seen.has('both')||(metric==='both' && seen.size))continue;
   const sourceScreen=screenNames.get(clean(row.sourceScreen,40).toLowerCase());
   const valid=row.status==='available' && sourceScreen && /^[A-Z]{2}[A-Z0-9]{9}\d$/.test(row.isin||'') && clean(row.name,120) &&
     (metric==='growth'||Number.isFinite(row.netEUR)) && (metric==='net'||Number.isFinite(row.growthPct));
   const verifiedQuote=row.currency==='EUR' && clean(row.exchange,12) && Number.isFinite(row.bid) && row.bid>0 &&
     Number.isFinite(row.ask) && row.ask>=row.bid && finiteTime(row.quoteAt) && row.quoteAt<=asOf && asOf-row.quoteAt<=120000;
   const margin=Number.isFinite(row.netMarginPct) && row.netMarginPct>0 && Number.isFinite(row.capitalEUR) &&
     row.capitalEUR>0 && Number.isFinite(row.netEUR) && row.netEUR>0 &&
     Math.abs(row.netMarginPct-100*row.netEUR/row.capitalEUR)<=0.05;
   if(!valid && row.status!=='unavailable' && row.status!=='available')continue;
   const item={horizonDays,metric,status:valid && verifiedQuote && margin?'available':'unavailable'};
   if(item.status==='available'){
    Object.assign(item,{bid:row.bid,ask:row.ask,currency:'EUR',exchange:clean(row.exchange,12),quoteAt:row.quoteAt,netMarginPct:row.netMarginPct,priceLabel:clean(row.priceLabel,160)});
    Object.assign(item,{isin:row.isin,name:clean(row.name,120),sourceScreen});
    for(const k of ['capitalEUR','netEUR','p10EUR','growthPct'])if(Number.isFinite(row[k])&&(k!=='capitalEUR'||row[k]>0))item[k]=row[k];
    if(Number.isFinite(row.probability)&&row.probability>=0&&row.probability<=1)item.probability=row.probability;
   }else item.reason=row.status==='available' && !verifiedQuote?'Quotazione denaro/lettera recente in euro non verificata.':
     row.status==='available' && !margin?'Margine netto positivo al prezzo lettera non verificato.':clean(row.reason,280)||'Dati confrontabili insufficienti.';
   seen.add(metric);out.push(item);
  }
  if(!seen.has('both')){
   for(const metric of ['net','growth'])if(!seen.has(metric))out.push({horizonDays,metric,status:'unavailable',reason:'Graduatoria non disponibile per questo criterio.'});
  }
 }
 return out;
}
function opportunityLine(row){
 const duration=row.horizonDays===7?'7 giorni':'1 anno';
 const heading=duration+' · '+labels[row.metric];
 if(row.status!=='available')return heading+' — '+row.reason;
 const parts=[heading+' — '+row.name+' · '+row.isin,row.sourceScreen];
 const price=new Intl.NumberFormat('it-IT',{minimumFractionDigits:2,maximumFractionDigits:row.ask<0.1?6:4});
 parts.push((row.priceLabel?row.priceLabel+' · ':'')+'denaro '+price.format(row.bid)+' € / lettera '+price.format(row.ask)+' € ('+row.exchange+', '+fmt.format(row.quoteAt)+' Roma)');
 parts.push('margine netto atteso al prezzo lettera '+decimal.format(row.netMarginPct)+'%');
 if(Number.isFinite(row.netEUR))parts.push('netto atteso '+money.format(row.netEUR)+(row.capitalEUR?' su '+money.format(row.capitalEUR):''));
 if(Number.isFinite(row.probability))parts.push('probabilità di guadagno del modello '+decimal.format(100*row.probability)+'%');
 if(Number.isFinite(row.p10EUR))parts.push('10° percentile '+money.format(row.p10EUR));
 if(Number.isFinite(row.growthPct))parts.push('rialzo atteso '+decimal.format(row.growthPct)+'%');
 return parts.join(' · ');
}
function normalize(review,now){
 if(!review || !finiteTime(review.slotAt) || review.slotAt%SLOT_MS!==0 || !finiteTime(review.asOf) ||
    review.asOf<review.slotAt || review.asOf>now+120000 || review.asOf>=review.slotAt+SLOT_MS ||
    !(review.sourceAt===null || finiteTime(review.sourceAt) && review.sourceAt<=review.asOf+120000) ||
    !Array.isArray(review.positions) || review.positions.length>500)throw Error('Revisione del portafoglio non valida');
 const seen=new Set(),positions=review.positions.map(row=>{
  const isin=/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(row?.isin||'')?row.isin:null;
  const id=isin||clean(row?.id,70);
  if(!id || seen.has(id) || !clean(row?.action,100))throw Error('Identità o azione della revisione non valida');
  seen.add(id);
  const item={isin,id,name:clean(row.name,100)||id,action:clean(row.action,100),detail:clean(row.detail,14000)};
  const alternative=isin?sanitizeAlternative(row.alternative,'tr-portafoglio-calo-'+isin):null;
  if(alternative)item.alternative=alternative;
  return item;
 });
 const news=[];
 for(const raw of Array.isArray(review.news)?review.news:[]){
   if(!raw?.source || !raw.title || !raw.url)continue;
   let url;try{url=new URL(raw.url);}catch{continue;}
   if(url.protocol!=='https:' || url.username || url.password || url.href.length>1000)continue;
   const at=typeof raw.publishedAt==='string'?Date.parse(raw.publishedAt):raw.publishedAt;
   news.push({source:clean(raw.source,100),title:clean(raw.title,220),url:url.href,publishedAt:finiteTime(at)?at:null,
     scope:clean(raw.scope,80),isin:/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(raw.isin||'')?raw.isin:null});
   if(news.length===60)break;
 }
 let scope=clean(review.screenCoverage,1000);
 if(!scope && review.screenCoverage && typeof review.screenCoverage==='object'){
  scope=Object.entries(review.screenCoverage).filter(([k,v])=>k.length<=90 && (typeof v==='string'||Number.isFinite(v))).map(([k,v])=>k+' '+clean(String(v),110)).join(' · ').slice(0,1000);
 }
 const switches=(Array.isArray(review.switches)?review.switches:[]).slice(0,3).map(row=>({brief:clean(row?.brief,700),detail:clean(row?.detail,5000)})).filter(row=>row.brief);
 return {slotAt:review.slotAt,asOf:review.asOf,sourceAt:review.sourceAt,switches,summary:clean(review.summary,2000),coverage:clean(review.coverage,1200),screenCoverage:scope,positions,news,opportunities:normalizeOpportunities(review.opportunities,review.asOf)};
}

function clip(str,n){return str.length<=n?str:str.slice(0,n-1)+'…';}
export function fitPortfolioReview(raw,now=Date.now()){
 const report=normalize(raw,now),total=report.positions.length;
 const full=report.positions.map(p=>{
  const alt=p.alternative?alternativeText({action:'Rivaluta',tag:'tr-portafoglio-calo-'+p.isin,alternative:p.alternative}):'';
  return {head:p.name+' · '+(p.isin||'ISIN non disponibile, ID '+p.id)+' — '+p.action,detail:p.detail,alt};
 });
 const assemble=(count,mode)=>{
  const rows=full.slice(0,count).map(r=>mode===0?[r.head,r.detail,r.alt].filter(Boolean).join('\n'):r.head);
  const lines=['Revisione del '+fmt.format(report.asOf)+' (Roma).',report.sourceAt?'Portafoglio osservato il '+fmt.format(report.sourceAt)+' (Roma).':'Orario di acquisizione del portafoglio non disponibile.',
   clip(report.summary,mode===0?2000:260),
   ...(report.switches.length?(mode===0?report.switches.map(row=>[row.brief,row.detail].filter(Boolean).join(' ')):['Sono disponibili '+report.switches.length+' scenari di cambio. Apri Rialloca per i guadagni netti in euro e il confronto alle cinque scadenze.']):['Nessun confronto di vendita e riacquisto con dati abbinati in questa revisione.']),
   clip(report.coverage,mode===0?1200:180),clip(report.screenCoverage,mode===0?1000:160),...report.opportunities.map(opportunityLine),...rows];
  const news=report.news.slice(0,mode===0?60:mode===1?2:0);
  for(const n of news)lines.push([n.source,n.title,n.publishedAt?fmt.format(n.publishedAt)+' (Roma)':'',n.isin||n.scope,n.url].filter(Boolean).join(' · '));
  if(news.length<report.news.length)lines.push('Fonti riportate '+news.length+' su '+report.news.length+'. Tutte le fonti sono nel rapporto sul PC.');
  if(mode>0)lines.push('Versione sintetica. Confronti completi e capitale della vendita in Rialloca: https://valfredalf-crypto.github.io/d-4-38/segnali/mobile/?tab=reallocate');
  if(count<total)lines.push('Posizioni riportate '+count+' su '+total+'. Altre '+(total-count)+' nel rapporto completo sul PC.');
  const body=lines.filter(Boolean).join('\n\n'),bytes=Buffer.from(JSON.stringify({body,positionsIncluded:count,positionsTotal:total,compact:mode>0}));
  const payload={kind:'tr-portfolio-review-v1',slotAt:report.slotAt,at:report.asOf,encoding:'gzip-base64',sha256:sha(bytes),data:gzipSync(bytes).toString('base64')};
  return {message:payload,positionsIncluded:count,positionsTotal:total,compact:mode>0,payloadBytes:Buffer.byteLength(JSON.stringify(payload)),sourceBytes:bytes.length};
 };
 const fits=x=>x.payloadBytes<=MAX_BYTES && x.sourceBytes<=60000;
 for(const mode of [0,1,2]){const result=assemble(total,mode);if(fits(result))return {...result,report};}
 let lo=0,hi=total;
 while(lo<hi){const mid=Math.ceil((lo+hi)/2);if(fits(assemble(mid,2)))lo=mid;else hi=mid-1;}
 const result=assemble(lo,2);if(!fits(result))throw Error('Revisione oltre il limite di invio');
 return {...result,report};
}
async function writeJSON(file,data){
 const tmp=file+'.'+randomUUID()+'.tmp';
 try{await fs.writeFile(tmp,JSON.stringify(data),{mode:0o600,flag:'wx'});await fs.rename(tmp,file);}
 finally{await fs.unlink(tmp).catch(()=>{});}
}

export async function sendPortfolioReview({root=process.env.TR_LIVE || 'C:/Users/utente/Documents/TR-Screener-Autorun/push',review,now=Date.now()}={}){
 const stableContext=await loadStableGrowthContext(path.resolve(root,'..'),now);
 review=filterStableReview(review,stableContext);
 const prepared=fitPortfolioReview(review,now),{report,positionsIncluded,positionsTotal,compact,payloadBytes}=prepared;
 const base={slotAt:report.slotAt,sent:0,positionsIncluded,positionsTotal,compact,payloadBytes,deviceReceiptVerified:false};
 if(now<report.slotAt || now>=report.slotAt+SLOT_MS)return {...base,status:'expired_slot'};
 const cache=path.join(path.resolve(root),'data','cache'),archive=path.join(path.resolve(root),'..','mobile','private','revisioni');
 await fs.mkdir(archive,{recursive:true});
 const getTarget=async()=>selectSegnaliTarget(await fileJSON(path.join(cache,'push-iscritti.json')),await fileJSON(path.join(cache,'push-segnali-target.json')));
 const sub=await getTarget(),recipient=sha(sub.endpoint);
 const release=await acquireCaptureLock(cache,now,'portfolio-review.lock');
 if(!release)return {...base,status:'busy'};
 try{
  const stateFile=path.join(archive,report.slotAt+'-'+recipient.slice(0,20)+'.delivery.json'),fullFile=path.join(archive,report.slotAt+'.json');
  let prior;try{prior=await fileJSON(stateFile);}catch(e){if(e.code!=='ENOENT')throw e;}
  if(prior?.status==='accepted_by_push_service')return {...base,status:'already_sent',lastHttp:prior.lastHttp ?? null};
  if(prior && ['pending','uncertain'].includes(prior.status))return {...base,status:'delivery_unconfirmed'};
  await writeJSON(fullFile,report);
  const keys=await fileJSON(path.join(cache,'push-vapid.json'));
  const {sendPush}=await import(pathToFileURL(path.resolve(root,'lib','webpush.js')).href);
  const current=await getTarget();
  if(current.endpoint!==sub.endpoint || current.keys.auth!==sub.keys.auth || current.keys.p256dh!==sub.keys.p256dh)throw Error('Destinatario della revisione cambiato durante la preparazione');
  const marker={schema:1,slotAt:report.slotAt,recipient,at:now,positionsIncluded,positionsTotal,payloadBytes};
  await writeJSON(stateFile,{...marker,status:'pending'});
  let result;
  try{result=await sendPush(sub,prepared.message,keys,{subject:'https://valfredalf-crypto.github.io/d-4-38/',topic:sha('review-'+report.slotAt).slice(0,24),ttl:Math.max(1,Math.floor((report.slotAt+SLOT_MS-now)/1000))});}
  catch{await writeJSON(stateFile,{...marker,status:'uncertain'});return {...base,status:'delivery_unconfirmed'};}
  const http=Number.isInteger(result?.status)?result.status:null,accepted=result?.ok===true && http>=200 && http<300;
  const status=accepted?'accepted_by_push_service':http!==null && (http<200||http>=300)?'rejected':'uncertain';
  await writeJSON(stateFile,{...marker,status,lastHttp:http});
  return {...base,status:status==='uncertain'?'delivery_unconfirmed':status,lastHttp:http,sent:accepted?1:0};
 }finally{await release();}
}
