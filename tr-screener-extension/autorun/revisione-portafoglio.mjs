import {readReviewCapture,reviewMatchesSnapshot,assertReportHoldings} from './portfolio-report-capture.mjs';
import {loadStableGrowthContext,filterStableMarket,filterStableSnapshot,filterStableReview,stableFilterText} from './stable-growth-filter.mjs';
// Read-only portfolio review. The private snapshot and the full audit stay on this PC.
import {previousCompleteAnalysis} from './mobile/segnali/last-complete-analysis.mjs';
import {currentPortfolioCash} from './mobile/segnali/portfolio-cash.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {mirrorVerifiedReport} from './portfolio-drive-mirror.mjs';
import {syncPortfolioReport} from './portfolio-report-sync.mjs';
import {writePortfolioReport,formatProposalTerms} from './report-portafoglio.mjs';
import {conditionalAlternatives} from './conditional-alternatives.mjs';
const nativeRoot = path.dirname(fileURLToPath(import.meta.url));
const HALF_HOUR = 1800000;
const names = ['ETF selezione 2','Azioni selezione 2'];
const euro = n => new Intl.NumberFormat('it-IT',{style:'currency',currency:'EUR'}).format(n);
const timeRome=t=>new Intl.DateTimeFormat('it-IT',{timeZone:'Europe/Rome',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'}).format(t);
const pct = n => new Intl.NumberFormat('it-IT',{maximumFractionDigits:1}).format(n)+'%';
const finite=Number.isFinite;
const tidy=s=>String(s||'').replace(/[\r\n\t]+/g,' ').trim();
const fresh=(t,at,ttl)=>Number.isSafeInteger(t)&&t<=at+1000&&t>=at-ttl;
/** A dated model reference, never a purchase list. The current stability filter is applied separately. */
export function descriptiveTopFive(report,asOf){
 const result={asOf:report?.asOf??null,capitalEUR:5000,horizonDays:365,scope:'descriptive_before_stability_filter',
  purchaseEligible:false,rows:{etf:[],stock:[]},reason:null};
 if(report?.schema!==1||!fresh(report.asOf,asOf,120000)||!Array.isArray(report.rows)){
  result.reason='fresh_screen_live_unavailable';return result;
 }
 const seen={etf:new Set(),stock:new Set()};
 for(const type of ['etf','stock']){
  const rows=report.rows.filter(r=>r?.assetType===type&&r.horizonDays===365&&r.capitalEUR===5000&&
   r.validation==='scenario_only'&&r.incomeBasis==='price_only'&&r.venueVerified===true&&
   r.balancedEligible===true&&r.eligibleForPurchase===true&&r.exchange==='TIB'&&r.currency==='EUR'&&
   typeof r.isin==='string'&&/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(r.isin)&&
   finite(r.bid)&&r.bid>0&&finite(r.ask)&&r.ask>=r.bid&&fresh(r.quoteAt,asOf,120000)&&
   fresh(r.membershipAsOf,asOf,86400000)&&finite(r.netEUR)&&r.netEUR>0&&
   finite(r.p10EUR)&&r.p10EUR>=-5000&&finite(r.probability)&&r.probability>0&&r.probability<=1)
   .sort((a,b)=>b.netEUR-a.netEUR||b.p10EUR-a.p10EUR||a.isin.localeCompare(b.isin));
  for(const row of rows){
   if(seen[type].has(row.isin))continue;
   seen[type].add(row.isin);
   result.rows[type].push({isin:row.isin,name:tidy(row.name||row.isin).slice(0,100),assetType:type,
    rank:result.rows[type].length+1,capitalEUR:5000,horizonDays:365,netMeanEUR:row.netEUR,
    netP10EUR:row.p10EUR,probabilityGain:row.probability,askEUR:row.ask,bidEUR:row.bid,
    quoteAt:row.quoteAt,exchange:'TIB',currency:'EUR',modelStatus:'scenario_only',purchaseEligible:false,
    purchaseReason:'Percorso stabile osservato a 12 e 24 ore non verificato'});
   if(result.rows[type].length===5)break;
  }
 }
 result.reason=result.rows.etf.length||result.rows.stock.length?'reference_only_not_purchase_eligible':'no_fresh_comparable_estimates';
 return result;
}
async function loadDescriptiveTopFive(root,asOf){
 try{
  const file=path.join(root,'data','cache','balanced-candidates','screen-live.json');
  if((await fs.stat(file)).size>8*1024*1024)throw Error('oversize');
  return descriptiveTopFive(JSON.parse(await fs.readFile(file,'utf8')),asOf);
 }catch{return descriptiveTopFive(null,asOf);}
}
function provenScreen(screen,label) {
 return screen && screen.verified===true && tidy(screen.name).toLowerCase()===label.toLowerCase() &&
   ((typeof screen.id==='string' && !!screen.id) || (screen.source==='authenticated_rendered_screen' && screen.uiEvidence?.at===screen.membershipAsOf)) && Array.isArray(screen.rows);
}
async function external(module,fn,params,empty) {
 try {return await (await import(module))[fn](params) || empty;} catch {return empty;}
}
export function priceLeaders({markets,ids,asOf}){
 const opportunities=[];
 for(const horizonDays of [7,365]){
  const market=markets?.[horizonDays];
  const eligible=[];
  for(const row of market?.rows||[]){
   const bid=row.bid,ask=row.ask,quoteAt=row.quoteAt,capital=row.capitalEUR,net=row.netEUR,growth=row.priceGrowthPct;
   const probability=finite(row.probability)?row.probability:finite(row.probabilityPct)?row.probabilityPct/100:null;
   if(!ids.has(row.isin)||row.horizonDays!==horizonDays||capital!==5000||row.currency!=='EUR'||
      !row.exchange || !(bid>0 && ask>=bid) || !fresh(quoteAt,asOf,120000) ||
      !(growth>0 && probability>.5 && probability<=1) || !finite(net)||!finite(row.p10EUR)||row.p10EUR < -capital ||
      net<=Math.max(2,capital*(ask-bid)/ask))continue;
   if(finite(row.askSize) && row.askSize*ask < capital-1)continue;
   eligible.push({horizonDays,status:'available',isin:row.isin,name:row.name,sourceScreen:ids.get(row.isin).join(' / '),
    capitalEUR:capital,netEUR:net,p10EUR:row.p10EUR,probability,growthPct:growth,bid,ask,quoteAt,
    exchange:row.exchange,currency:'EUR',netMarginPct:100*net/capital,priceLabel:'Margine stimato positivo al prezzo lettera'});
  }
  if(!eligible.length){
   opportunities.push({horizonDays,metric:'both',status:'unavailable',reason:'Nessuna alternativa verificata delle due schede supera i controlli di prezzo, costi e probabilità su questa durata.'});continue;
  }
  const ordered=(key)=>eligible.slice().sort((a,b)=>b[key]-a[key]||b.p10EUR-a.p10EUR||a.isin.localeCompare(b.isin))[0];
  const net=ordered('netEUR'),growth=ordered('growthPct');
  opportunities.push({...net,metric:net.isin===growth.isin?'both':'net'});
  if(growth.isin!==net.isin)opportunities.push({...growth,metric:'growth'});
 }
 return opportunities;
}
const switchHorizons=new Map([[7,'7 giorni'],[91,'3 mesi'],[365,'1 anno']]);
const isAmount=value=>Number.isFinite(value)&&value>=0;

/** Reuse the same priced and budgeted alternatives the portfolio panel received. */
export function reviewSwitches(snapshot,sourceAt,heldIds,screenIds,asOf){
 const result=[],seen=new Set();
 if(!heldIds.size || !fresh(sourceAt,asOf,900000) || snapshot?.source?.collectedAt!==sourceAt)return result;
 const scenarios=snapshot.reallocation?.scenarios;
 if(!Array.isArray(scenarios))return result;
 for(const row of scenarios){
  if(!row || !switchHorizons.has(row.horizonDays) || seen.has(row.horizonDays) ||
     !heldIds.has(row.fromId) || row.fromId===row.toId || !screenIds.get(row.toId)?.includes(row.sourceScreen) ||
     row.portfolioAt!==sourceAt || !fresh(row.quoteAt,asOf,900000) ||
     row.executable!==false || !['keep','conditional_review'].includes(row.decision))continue;
  if(![row.holdNetEUR,row.switchNetEUR,row.incrementalEUR,row.deltaMinEUR,row.deltaMaxEUR].every(finite) ||
     row.deltaMaxEUR<row.deltaMinEUR || Math.abs(row.switchNetEUR-row.holdNetEUR-row.incrementalEUR)>.03 ||
     ![row.amountEUR,row.buyValueEUR,row.feesNowEUR].every(isAmount) || !(row.amountEUR>0 && row.buyValueEUR>0) ||
     row.buyValueEUR>row.amountEUR+.02)continue;
  seen.add(row.horizonDays);
  const title='Riallocazione a '+switchHorizons.get(row.horizonDays);
  const leg=name=>tidy(name).slice(0,75);
  const brief=title+' · '+(row.decision==='keep'?'Mantieni. Ipotesi esaminata':'Ipotesi di cambio')+
   ' · vendi '+euro(row.amountEUR)+' di '+leg(row.fromName)+' ('+row.fromId+'), acquista '+euro(row.buyValueEUR)+' di '+leg(row.toName)+' ('+row.toId+').'+
   ' Netto atteso sulla quota: mantieni '+euro(row.holdNetEUR)+', cambia '+euro(row.switchNetEUR)+', differenza '+euro(row.incrementalEUR)+'.';
  const taxNote=row.taxBasisKnown?'Base fiscale disponibile.':'Base fiscale ignota: medie calcolate ipotizzando nessuna plusvalenza alla vendita di oggi. Differenza fra le ipotesi fiscali '+euro(row.deltaMinEUR)+' / '+euro(row.deltaMaxEUR)+'.';
  const timing=(fresh(row.quoteAt,asOf,120000)?'Prezzi del ':'Ultimi prezzi, scaduti, del ')+timeRome(row.quoteAt)+' (Roma).';
  const risk=finite(row.holdP10EUR)&&finite(row.switchP10EUR)?' Decimo percentile sulla quota: mantieni '+euro(row.holdP10EUR)+', cambia '+euro(row.switchP10EUR)+'.':'';
  const quantity=row.quantityKnown?'':' Quantità vendibile da verificare.';
  const detail='Costi immediati nel calcolo '+euro(row.feesNowEUR)+'.'+risk+quantity+'\n'+formatProposalTerms(row,{compact:true}).join('\n');
  result.push({toId:row.toId,brief:brief+' '+taxNote+' '+timing,detail});
 }
 return result;
}
/** Each alternative compares a different target with keeping this specific holding. */
export function holdingChoices(snapshot,id,sourceAt,screenIds,asOf){
 const group=snapshot?.reallocation?.byPosition?.find(p=>p.fromId===id)?.horizons?.find(h=>h.horizonDays===365);
 if(!group || !Array.isArray(group.scenarios))return [];
 const selected=new Set();
 const ranked=group.scenarios.filter(row=>row?.fromId===id && row.horizonDays===365 && finite(row.incrementalEUR))
  .sort((a,b)=>b.incrementalEUR-a.incrementalEUR||String(a.toId).localeCompare(String(b.toId)));
 const choices=[];
 for(const row of ranked){
  if(selected.has(row.toId) || !reviewSwitches({...snapshot,reallocation:{scenarios:[row]}},sourceAt,new Set([id]),screenIds,asOf).length)continue;
  selected.add(row.toId);choices.push(row);
  if(choices.length===3)break;
 }
 return choices;
}

export async function buildReview({source,refs,market,markets,context,asOf,root,resolve,readHeld,snapshot,conditionalSnapshot,referenceTopFive}){
 if(source?.source?.method==='passive_visible_dom')source={...source,...currentPortfolioCash(source,asOf)};
 const slotAt=asOf-asOf%HALF_HOUR;
 const sourceAt=source?.source?.collectedAt;
 const stamped=Number.isSafeInteger(sourceAt) && sourceAt<=asOf+1000;
 const panelOK=stamped && ['trade-republic-session','trade-republic-export'].includes(source?.source?.kind) &&
   (source.source.portfolioWidgetComplete===true || source.source.portfolioComplete===true);
 const rows=panelOK && Array.isArray(source.positions)?source.positions:[];
 const valid=rows.length<=500 && rows.every(p=>p && typeof p.id==='string' && finite(p.marketValueEUR) && p.marketValueEUR>=0) &&
   new Set(rows.map(p=>p.id)).size===rows.length;
 const held=valid?rows:[];
 const recent=panelOK && valid && fresh(sourceAt,asOf,900000);
 const cash=panelOK && finite(source.cashEUR)?source.cashEUR:null;
 const total=held.reduce((s,p)=>s+p.marketValueEUR,0);
 const maxWeight=source?.constraints?.maxPositionWeight;
 const limit=finite(maxWeight)&&maxWeight>0&&maxWeight<=1?maxWeight:.15;
 const available=new Map(),screenCoverage={}, ids=new Map();
 for(const name of names){
  const screen=refs?.screens?.find(s=>provenScreen(s,name));
  if(!screen){screenCoverage[name]='scheda non verificata';continue;}
  const rawStamp=screen.membershipAsOf??refs.snapshotAt??refs.asOf;
  const stamp=typeof rawStamp==='string'?Date.parse(rawStamp):rawStamp;
  if(!fresh(stamp,asOf,24*3600000)){screenCoverage[name]='appartenenza da aggiornare';continue;}
  const unique=new Set(screen.rows.map(p=>p.isin).filter(Boolean));
  for(const id of unique){if(!ids.has(id))ids.set(id,[]);ids.get(id).push(name);}
  available.set(name,screen);
  const label=n=>Number.isSafeInteger(n)&&n>=0?n:'n.d.';
  screenCoverage[name]=unique.size+' ISIN verificati su '+label(screen.expected)+' attesi; '+label(screen.ranked)+' con stima alla fonte';
 }
 const opportunities=priceLeaders({markets,ids,asOf});
 const allowedRows=(market?.rows||[]).filter(r=>ids.has(r.isin));
 const checkedMarket={...market,rows:allowedRows,examined:allowedRows.length,reason:available.size?'Nessuna alternativa delle schede con dati comparabili, recenti e adatti al profilo.':'Appartenenza alle schede da verificare.'};
 const readMarket=async()=>checkedMarket,readPortfolio=async()=>source;
 const positions=[];
 for(const p of held){
  const weight=total>0?p.marketValueEUR/total:0;
  let action=recent?(weight>limit?'Rivedi il peso':'Mantieni in osservazione'):'Aggiorna i dati';
  let detail=euro(p.marketValueEUR)+' · '+pct(weight*100)+' dei titoli.';
  if(recent && weight>limit)detail+=' Oltre il '+pct(limit*100)+' per strumento del profilo.';
  if(!recent)detail+=' Ultima lettura disponibile; valutazione sospesa.';
  let alternative=null;
  if(recent && typeof resolve==='function'){
   try{
    const a=await resolve({tag:'tr-portafoglio-calo-'+p.id,root,now:()=>asOf,readPortfolio,readMarket});
    if(a?.kind==='switch' && a.sourceIsin===p.id && a.toIsin!==p.id && ids.has(a.toIsin) && allowedRows.some(r=>r.isin===a.toIsin)){
     alternative={...a,sourceScreen:ids.get(a.toIsin).join(' / ')};
     if(a.kind==='switch')action='Valuta la riallocazione';
     detail+=' Alternativa da '+alternative.sourceScreen+'.';
    } else if(a?.kind==='none' && a.reason) detail+=' '+tidy(a.reason).slice(0,150);
   } catch {detail+=' Confronto netto indisponibile.';}
  }
  const choices=recent?holdingChoices(snapshot,p.id,sourceAt,ids,asOf):[];
  if(choices.length){
   const lead=choices[0];
   action=lead.decision==='keep'?'Mantieni sulla base del confronto a 1 anno':'Valuta il cambio a 1 anno';
   if(!lead.taxBasisKnown)detail+=' Base fiscale ignota: ipotesi centrale senza plusvalenza alla vendita di oggi.';
   detail+=' Alternative annuali separate sulla stessa posizione, rispetto a mantenerla: '+
    choices.map(row=>tidy(row.toName).slice(0,65)+' ('+row.toId+'), vendita '+euro(row.amountEUR)+', acquisto '+euro(row.buyValueEUR)+', differenza attesa '+euro(row.incrementalEUR)+'. '+formatProposalTerms(row,{compact:true}).join(' / ')).join('\n');
   alternative=null;
   detail+=' Negli scenari di Rialloca trovi anche l’intervallo fiscale e i prezzi.';
  }
  let candidate=null;
  if(recent && typeof readHeld==='function')try{candidate=await readHeld(root,p.id,asOf,asOf);}catch{}
  if(candidate && finite(candidate.netEUR) && finite(candidate.p10EUR)){
   detail+=' Scenario su 5.000 € nuovi a 1 anno: media '+euro(candidate.netEUR)+', 10° percentile '+euro(candidate.p10EUR)+'.';
  }
  const venue=(context?.observations||[]).find(x=>x.kind==='venue_reference' && x.isin===p.id &&
    x.corroboration?.matchingPrice===true && x.currency==='EUR' && finite(x.value) && x.value>0);
  const observedAt=typeof venue?.observedAt==='number'?venue.observedAt:Date.parse(venue?.observedAt);
  if(venue && fresh(observedAt,asOf,7*86400000)){
   detail+=' Riferimento Milano '+euro(venue.value)+' del '+timeRome(observedAt)+'; sede diversa da TIB.';
  }
  positions.push({stableTargetIds:[...choices.map(r=>r.toId),...(alternative?[alternative.toIsin]:[])],isin:p.id,name:tidy(p.name||p.id),action,detail,alternative,marketValueEUR:p.marketValueEUR,weightPct:weight*100,sourceScenario:candidate});
 }
 const datedNews=(Array.isArray(context?.items)?context.items:[]).filter(item=>{
   const t=typeof item.publishedAt==='number'?item.publishedAt:Date.parse(item.publishedAt);
   return fresh(t,asOf,7*86400000) && typeof item.url==='string' && /^https:\/\//.test(item.url) && item.source && item.title;
 }).sort((a,b)=>Number(!!b.isin)-Number(!!a.isin) || new Date(b.publishedAt)-new Date(a.publishedAt));
 const sources=new Set();
 const distinct=datedNews.filter(n=>!sources.has(n.source)&&sources.add(n.source));
 const news=[...distinct,...datedNews.filter(n=>!distinct.includes(n))].slice(0,3);
 const bookCoverage=allowedRows.filter(r=>fresh(r.quoteAt,asOf,120000)).length;
 const conditional=conditionalAlternatives({snapshot:conditionalSnapshot??snapshot,source,referenceTopFive,asOf,screenIds:ids});
 for(const p of positions){
  const first=conditional.find(row=>row.fromId===p.isin)?.alternatives?.[0];
  if(first?.kind==='paired_sale_model')p.detail+=' Scenario condizionale sul lotto da approfondire: '+tidy(first.toName)+' ('+first.toId+'). Non è un acquisto approvato: percorso stabile 12/24 ore non verificato. Il confronto sui proventi della vendita è nel rapporto.';
  else if(first)p.detail+=' Il rapporto include riferimenti di mercato su 5.000 € che non costituiscono confronti personalizzati sui proventi della vendita.';
 }
 const summary=!panelOK||!valid?'Portafoglio da aggiornare dal PC.':(recent?'Portafoglio letto dal PC. ':'Ultimo portafoglio disponibile. ')+
  held.length+' posizioni, titoli '+euro(total)+'. '+(cash===null?'Liquidità non rilevata.':'Saldo '+euro(cash)+', spendibile '+euro(Math.max(cash,0))+'.');
 const coverage='Classifica limitata alle alternative rivalutate con book recente ('+bookCoverage+' a 1 anno). '+
  (held.some(p=>p.costBasisKnown!==true)?'Costo fiscale mancante per una o più vendite. ':'')+
  (news.length?'Notizie con fonte e data.':'Nessuna notizia recente verificata in questo ciclo.');
 const switches=reviewSwitches(snapshot,sourceAt,new Set(held.map(p=>p.id)),ids,asOf);
 return {slotAt,asOf,sourceAt:stamped?sourceAt:null,cashEUR:cash,positions,summary,coverage,news,screenCoverage,opportunities,switches,marketContext:context||null,portfolioFresh:recent,
  referenceTopFive:referenceTopFive||descriptiveTopFive(null,asOf),conditionalAlternatives:conditional};
}
export async function runReview({directory=nativeRoot,preview=false,now=Date.now}={}){
 const root=path.join(directory,'push');
 const {source,snapshot:originalSnapshot}=await readReviewCapture(directory,now);
 const initial=now();const positions=Array.isArray(source?.positions)?source.positions:[];
 const candidateMarket=horizonDays=>external('./balanced-candidates.mjs','getBalancedCandidates',{root,asOf:initial,excludeIsins:[],capitalEUR:5000,horizonDays,deadlineMs:6500},{});
 const [refs,market,shortMarket,context,engine,holding]=await Promise.all([
  external('./screener-reference.mjs','readScreenReferences',{nativeRoot:directory,now:initial},{}),
  candidateMarket(365),candidateMarket(7),
  external('./review-market-context.mjs','getReviewMarketContext',{nativeRoot:directory,positions,asOf:initial},{}),
  import('./rivaluta-alternative.mjs').catch(()=>null),import('./balanced-holdings.mjs').catch(()=>null)
 ]);
 const asOf=now(),stableContext=await loadStableGrowthContext(directory,asOf);
 const referenceTopFive=await loadDescriptiveTopFive(root,asOf);
 const snapshot=filterStableSnapshot(originalSnapshot,stableContext);
 const filteredMarket=filterStableMarket(market,stableContext),filteredShort=filterStableMarket(shortMarket,stableContext);
 const review=filterStableReview(await buildReview({snapshot,conditionalSnapshot:originalSnapshot,source,refs,market:filteredMarket,markets:{7:filteredShort,365:filteredMarket},context,asOf,root,resolve:engine?.resolveRivaluta,readHeld:holding?.readHeldScenario,referenceTopFive}),stableContext);
 if(originalSnapshot){
  review.captureId=originalSnapshot.id;
  if(!reviewMatchesSnapshot(review,originalSnapshot))throw Error('Acquisizioni discordanti: revisione sospesa prima di inviare.');
 }
 const previous=await previousCompleteAnalysis(directory,source,originalSnapshot,asOf);
 if(previous)review.summary+=' Nel rapporto trovi l’ultima analisi completa del '+timeRome(previous.generatedAt)+' (Roma).';
 const dir=path.join(directory,'mobile','private','revisioni-portafoglio');await fs.mkdir(dir,{recursive:true,mode:0o700});
 const file=path.join(dir,new Date(review.asOf).toISOString().replace(/:/g,'-')+'.json'),temp=file+'.'+process.pid+'.tmp';
 const reportFile=file.slice(0,-5)+'.txt';
 // The JSON is the commit marker for this pair; publish it after the text is checked.
 await writePortfolioReport(reportFile,originalSnapshot,review,previous,stableContext);
 assertReportHoldings(review,await fs.readFile(reportFile));
 await fs.writeFile(temp,JSON.stringify(review),{mode:0o600});await fs.rename(temp,file);
 const result=preview?{status:'preview',sent:0}:await (await import('./portfolio-review-push.mjs')).sendPortfolioReview({root,review,now:asOf});
 const archive=preview ? null : await mirrorVerifiedReport({nativeDirectory:directory,reportFile,slotAt:review.slotAt,asOf});
 let reportSync=null;
 if(!preview)try{reportSync=await syncPortfolioReport({nativeDirectory:directory,root,reportFile,slotAt:review.slotAt,asOf,snapshot:originalSnapshot,previous,archive});}
 catch(error){reportSync={status:'failed',sent:0,deviceReceiptVerified:false,reason:tidy(error.message).slice(0,220)};}
 return {archive,reportSync,slotAt:review.slotAt,asOf,sourceAt:review.sourceAt,positions:review.positions.length,screens:review.screenCoverage,opportunities:review.opportunities.map(x=>({horizonDays:x.horizonDays,metric:x.metric,status:x.status,isin:x.isin})),news:review.news.length,status:result.status,sent:result.sent,delivery:result};
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{
  const result=await runReview({preview:process.argv.includes('--preview')});console.log(JSON.stringify(result));
  if(!process.argv.includes('--preview') && !result.sent && !/already|duplicate|unchanged/i.test(result.status||''))process.exitCode=1;
  if(!process.argv.includes('--preview') && result.reportSync && !['accepted_by_push_service','already_sent'].includes(result.reportSync.status))process.exitCode=1;
 }catch(error){console.error(tidy(error.message).slice(0,220));process.exitCode=1;}
}
