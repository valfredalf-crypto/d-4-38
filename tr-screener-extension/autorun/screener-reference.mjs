import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';

const day=86400000;
const names={ETF:'ETF selezione 2',STOCK:'Azioni selezione 2'};
const isinPattern=/^[A-Z]{2}[A-Z0-9]{9}\d$/;
const exact=(s,n)=>String(s||'').trim().toLocaleLowerCase('it')===n.toLocaleLowerCase('it');
const read=async p=>JSON.parse((await fs.readFile(p,'utf8')).replace(/^\uFEFF/,''));
async function optional(p){try{return await read(p);}catch(e){if(e.code==='ENOENT')return null;throw e;}}
const stamp=(t,now)=>Number.isSafeInteger(t)&&t>0&&t<=now?t:null;
const cleanFilters=o=>o==null||(typeof o==='object'&&Object.keys(o).length===0);
async function completed(root,now){
  const dir=path.join(root,'esportazioni');
  const dirs=(await fs.readdir(dir)).filter(x=>/^\.partial-exp-\d{13}-[a-z0-9]+$/.test(x)).sort().reverse();
  for(const dirName of dirs){
    const id=dirName.slice(9),at=Number(id.split('-')[1]),folder=path.join(dir,dirName);
    if(!stamp(at,now))continue;
    const receipt=await optional(path.join(folder,'receipt.json'));
    if(receipt?.ok!==true||receipt.id!==id||!Number.isSafeInteger(receipt.righe)||receipt.righe<1)continue;
    const manifest=await read(path.join(folder,'manifest.json'));
    if(manifest.id!==id||manifest.expectedRows!==receipt.righe)continue;
    const valid=await Promise.all(['csv','json'].map(async ext=>{
      const stat=await fs.stat(path.join(dir,'trade-republic-'+id+'.'+ext)).catch(()=>null);
      return stat?.isFile()&&stat.size===receipt[ext+'Bytes'];
    }));
    if(valid.every(Boolean))return {folder,id,at,receipt,metadata:manifest.metadata};
  }
  throw Error('Nessun export completato con ricevuta e dimensioni coerenti');
}
function nativeQuote(r,snapshotAt,now){
  const q=r.liveExecutableQuote;
  if(!q||q.source!=='Trade Republic ticker'||!(/^[A-Z0-9]{2,12}$/.test(q.exchange))||q.requestId!==r.isin+'.'+q.exchange||
     [q.bidCurrency,q.askCurrency,q.currencyEvidence?.bid?.currency,q.currencyEvidence?.ask?.currency].some(c=>c!=='EUR')||
     !(Number.isFinite(q.bid)&&Number.isFinite(q.ask)&&q.bid>0&&q.ask>=q.bid))return null;
  const ts=[q.bidAt,q.askAt,q.retrievedAt];
  if(ts.some(t=>!stamp(t,now)||t>snapshotAt+120000)||Math.abs(q.bidAt-q.askAt)>60000||Math.max(q.bidAt,q.askAt)>q.retrievedAt+60000)return null;
  return {source:'authenticated_native_ticker_export',exchange:q.exchange,currency:'EUR',requestId:q.requestId,asOf:Math.min(snapshotAt,...ts)};
}
function scores(r,now){
  const out={};
  for(const [h,horizonDays] of [['1w',7],['3m',91],['1y',365]]){
    const f=r.pg?.[h],capital=f?.input?.capital??r.capitalEUR;
    if(!f||!Number.isFinite(capital)||capital<=0||![f.meanNetEUR,f.p10NetEUR,f.probabilityProfitPct].every(Number.isFinite)||f.probabilityProfitPct<0||f.probabilityProfitPct>100||!stamp(r.calculatedAt,now))continue;
    out[h]={netEUR:f.meanNetEUR,p10EUR:f.p10NetEUR,p90EUR:f.p90NetEUR,probability:f.probabilityProfitPct/100,capitalEUR:capital,horizonDays,forecastAt:r.calculatedAt,modelStatus:f.status,
      comparable:f.status==='conditional_uncalibrated' && capital===5000 && Number.isFinite(f.meanNetPct) &&
        Math.abs(f.meanNetEUR-capital*f.meanNetPct/100)<0.01 && Number.isFinite(f.medianNetEUR) && Number.isFinite(f.p90NetEUR) &&
        f.p10NetEUR<=f.medianNetEUR && f.medianNetEUR<=f.p90NetEUR && f.p10NetEUR>=-capital && f.meanNetEUR>=-capital};
  }
  return out;
}
function collectUI(audit,kind,now){
  const hit=audit?.classifica?.find(x=>exact(x.scheda,names[kind]));
  if(!hit||!stamp(audit.t,now))return null;
  const items=Array.isArray(hit.members)?hit.members:hit.prime;
  if(!Array.isArray(items))return null;
  const rows=[];
  for(const item of items){const [isin,name]=Array.isArray(item)?item:typeof item==='string'?[item,item]:[item?.isin,item?.name];if(isinPattern.test(isin))rows.push({isin,name});}
  return {at:audit.t,id:hit.screenerId??null,rows,expected:hit.righe};
}
export async function readScreenReferences({nativeRoot,now=Date.now()}){
  const destination=path.join(nativeRoot,'push','data','cache','screener-reference.json');
  const [exp,audit,saved]=await Promise.all([completed(nativeRoot,now),optional(path.join(nativeRoot,'ultima-verifica.json')),optional(destination)]);
  const etfPath=path.join(nativeRoot,'dati-etf.json'), etfStat=await fs.stat(etfPath).catch(()=>null);
  const signature=JSON.stringify([exp.id,audit?.t??null,etfStat?.size??null,etfStat?.mtimeMs??null]);
  if(saved?.schema===2&&saved.rankFields===2&&saved.signature===signature)return saved;
  const etf=etfStat?await read(etfPath):null;
  const screens=[],uiByKind={},ids={};
  for(const [kind,name] of Object.entries(names)){
    const ui=collectUI(audit,kind,now), previous=saved?.screens?.find(s=>s.kind===kind);
    const prior=previous?.uiEvidence;
    const oldProof=prior&&stamp(prior.at,now)&&now-prior.at<=day?prior:null;
    const proof=ui&&(!oldProof||ui.at>=oldProof.at)?ui:oldProof;
    uiByKind[kind]=proof;ids[kind]=new Set((proof?.rows||[]).map(r=>r.isin));
    const mapping=exp.metadata.selectionState?.find(s=>exact(s.name,name));
    const id=proof?.id??mapping?.id??null;
    const obs=kind==='ETF'&&id&&cleanFilters(mapping?.state?.filters)&&cleanFilters(mapping?.serverFilters)?exp.metadata.etfLoad?.observed?.find(x=>x.screenerId===id):null;
    const at=proof?.at??(obs&&stamp(obs.observedAt,now)&&stamp(etf?.t,now)?Math.min(obs.observedAt,etf.t):null);
    screens.push({name,id,kind,verified:!!at,membershipAsOf:at,source:proof?'authenticated_rendered_screen':'authenticated_named_screen_response_and_native_static_filter',expected:proof?.expected??obs?.expectedFromApp??null,observedRaw:obs?.observedUnique??null,received:0,ranked:0,rows:[],uiEvidence:proof,sourceIdVerified:!!id,acceptNativeEtf:kind==='ETF'&&!proof&&!!at&&!!obs});
  }
  const validEtf=new Set((etf?.righe||[]).filter(x=>x.valido===true).map(x=>x.r?.isin));
  const seen=new Set();let count=0;
  const files=(await fs.readdir(exp.folder)).filter(n=>/^\d{6}\.json$/.test(n)).sort();
  for(let index=0;index<files.length;index++){
    if(files[index]!==String(index).padStart(6,'0')+'.json')throw Error('Evidenza incompleta: blocco di export mancante');
    for(const r of await read(path.join(exp.folder,files[index]))){
      count++;if(!isinPattern.test(r.isin))continue;
      if(seen.has(r.isin))throw Error('ISIN duplicato nell’export');seen.add(r.isin);
      const kind=String(r.assetType).toUpperCase();const screen=screens.find(s=>s.kind===kind);
      if(!screen||!screen.verified)continue;
      if(!ids[kind].has(r.isin)&&!(screen.acceptNativeEtf&&validEtf.has(r.isin)&&r.sourceNames?.includes('ETF.receivedRaw:'+screen.id)))continue;
      const forecasts=scores(r,now),route=nativeQuote(r,exp.at,now);
      screen.rows.push({isin:r.isin,name:r.name,kind,sourceScreen:screen.name,membershipAsOf:screen.membershipAsOf,forecasts,...(forecasts['1y']??{}),quoteAt:route?.asOf??null,quoteVenue:route?.exchange??null,quoteRouteVerified:!!route,verifiedRouteAt:route?.asOf??null,routeEvidence:route});
    }
  }
  if(count!==exp.receipt.righe)throw Error('Conteggio dei blocchi diverso dalla ricevuta');
  for(const s of screens){
    const known=new Set(s.rows.map(x=>x.isin));
    for(const item of uiByKind[s.kind]?.rows||[]){if(!known.has(item.isin)){known.add(item.isin);s.rows.push({...item,kind:s.kind,sourceScreen:s.name,membershipAsOf:s.membershipAsOf,forecasts:{},quoteRouteVerified:false});}}
    s.rows.sort((a,b)=>(b.netEUR??-Infinity)-(a.netEUR??-Infinity)||a.isin.localeCompare(b.isin));
    s.received=s.rows.length;s.ranked=s.rows.filter(r=>Number.isFinite(r.netEUR)).length;
    s.complete=s.expected!=null&&s.received===s.expected;
    delete s.acceptNativeEtf;
  }
  const result={schema:2,rankFields:2,asOf:now,snapshotAt:exp.at,exportId:exp.id,signature,screens};
  const tmp=destination+'.'+randomUUID()+'.tmp';await fs.mkdir(path.dirname(destination),{recursive:true});
  try{await fs.writeFile(tmp,JSON.stringify(result),{mode:0o600});await fs.rename(tmp,destination);}finally{await fs.rm(tmp,{force:true});}
  return result;
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url){
  const nativeRoot=process.env.TR_NATIVE_ROOT??'C:/Users/utente/Documents/TR-Screener-Autorun';
  const r=await readScreenReferences({nativeRoot});console.log(JSON.stringify({snapshotAt:r.snapshotAt,exportId:r.exportId,screens:r.screens.map(({rows,uiEvidence,...s})=>({...s,week:rows.filter(r=>r.forecasts['1w']).length,routes:rows.filter(r=>r.quoteRouteVerified).length}))}));
}
