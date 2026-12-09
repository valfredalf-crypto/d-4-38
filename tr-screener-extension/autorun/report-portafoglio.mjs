import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const periods=new Map([[7,'7 giorni'],[91,'3 mesi'],[365,'1 anno']]);
const targetPeriods=new Map([['1m','1 mese'],['6m','6 mesi'],['1y','1 anno'],['3y','3 anni']]);
const amount=new Intl.NumberFormat('it-IT',{style:'currency',currency:'EUR'});
const probability=new Intl.NumberFormat('it-IT',{style:'percent',maximumFractionDigits:2});
const stamp=new Intl.DateTimeFormat('it-IT',{timeZone:'Europe/Rome',dateStyle:'short',timeStyle:'medium'});
const eur=value=>Number.isFinite(value)?amount.format(value):'n.d.';
const when=value=>Number.isFinite(value)?stamp.format(value):'n.d.';
const pct=value=>Number.isFinite(value)?probability.format(value):'n.d.';
const clean=s=>String(s??'').replace(/[\r\n\t]+/g,' ').trim();

export function formatPortfolioReport(snapshot,review){
 const at=review.asOf,positions=snapshot?.positions||[];
 const output=['TR Segnali · Revisione del portafoglio',when(at)+' (Roma)',''];
 const add=(...lines)=>output.push(...lines);
 if(!snapshot || !Array.isArray(snapshot.positions)){
  add('Snapshot del portafoglio indisponibile per questa revisione.',clean(review.summary));
 }else{
  const fresh=at>=snapshot.source?.collectedAt && at-snapshot.source.collectedAt<=900000;
  add('Posizioni osservate il '+when(snapshot.source?.collectedAt)+' (Roma) · '+(fresh?'entro 15 minuti dalla revisione':'ultimo dato disponibile')+'.',
   'Totale delle '+positions.length+' posizioni osservate '+eur(snapshot.observedAllocation?.totalObservedEUR)+', liquidità '+eur(snapshot.cashEUR)+'.','');
  for(const p of positions)add(clean(p.name)+' ('+p.id+') · '+eur(p.marketValueEUR));
  add('','Alternative finanziate dalla vendita','Ciascuna opzione usa il ricavato della stessa vendita. Le opzioni sono indipendenti.');
  for(const [days,label] of periods){
   add('','Orizzonte di '+label);
   const best=snapshot.reallocation?.scenarios?.find(r=>r.horizonDays===days);
   if(best && best.fromId!==best.toId && Number.isFinite(best.incrementalEUR)){
    add('Miglior singolo cambio fra quelli esaminati: '+clean(best.fromName)+' → '+clean(best.toName)+
     ', differenza media '+eur(best.incrementalEUR)+' rispetto a mantenere. '+(best.decision==='conditional_review'?'Cambio da valutare.':'Il confronto per il profilo bilanciato indica di mantenere.'));
   }
   for(const p of positions){
    const group=snapshot.reallocation?.byPosition?.find(entry=>entry.fromId===p.id)?.horizons?.find(entry=>entry.horizonDays===days);
    const targets=new Set();
    const reference=group && !group.scenarios?.length && group.lastComparison?.status==='last_observed' && group.lastComparison.validUntil>=at ? group.lastComparison : null;
    const rows=(reference?.scenarios||group?.scenarios||[]).filter(row=>row.fromId===p.id && row.horizonDays===days && row.toId!==p.id && Number.isFinite(row.incrementalEUR))
     .sort((a,b)=>b.incrementalEUR-a.incrementalEUR).filter(row=>{if(targets.has(row.toId))return false;targets.add(row.toId);return true;}).slice(0,3);
    add('',clean(p.name)+' ('+p.id+') · '+(rows.length?(group.decision==='conditional_review'?'Valuta il cambio':'Mantieni'):'Confronto indisponibile')+' · '+rows.length+' alternative.');
    if(!rows.length){add(clean(group?.reason||snapshot.reallocation?.scenarioCoverage?.reason||'Mancano dati confrontabili.'));continue;}
    if(reference)add('Ultimo confronto disponibile del '+when(reference.sampledAt)+' (Roma). Quotazioni da aggiornare.');
    rows.forEach((r,i)=>{
     add((i+1)+'. '+clean(r.toName)+' ('+r.toId+'). Vendi '+r.sellQty+' a '+eur(r.sellBidEUR)+' = '+eur(r.amountEUR)+'. Acquista '+r.buyQty+' a '+eur(r.buyAskEUR)+' = '+eur(r.buyValueEUR)+'.',
      '   Netto atteso sulla quota: mantenendo '+eur(r.holdNetEUR)+', cambiando '+eur(r.switchNetEUR)+', differenza '+eur(r.incrementalEUR)+'.',
      '   Differenza nelle ipotesi fiscali da '+eur(r.deltaMinEUR)+' a '+eur(r.deltaMaxEUR)+'. Decimo percentile: mantenendo '+eur(r.holdP10EUR)+', cambiando '+eur(r.switchP10EUR)+'.',
      '   Commissioni oggi '+eur(r.feesNowEUR)+', saldo residuo ipotizzato '+eur(r.cashAfterEUR)+'. Prezzi del '+when(r.quoteAt)+' (Roma).'+
      (r.taxBasisKnown?'':' Stime centrali con plusvalenza tassabile nulla alla vendita di oggi.')+
      (r.quantityKnown?'':' Quantità vendibile da verificare.')+
      (r.saleVenueConfirmed===false?' Sede di vendita sul conto da confermare.':'')+
      (r.cashReserveTargetMet===false?' Riserva del 5% non raggiunta in tutte le ipotesi fiscali.':''));
     if(Array.isArray(r.targetPerformance)){
      add('   Guadagno netto cumulato del solo titolo acquistato, per '+r.buyQty+' unità. Capitale impiegato incluso il costo di acquisto.');
      for(const [key,duration] of targetPeriods){
       const row=r.targetPerformance.find(x=>x.horizon===key);
       if(row?.status==='available' && [row.netEUR,row.netPct,row.capitalEUR].every(Number.isFinite)){
        let note='';
        if(key==='3y'){
         const checks=[];
         if(Number.isSafeInteger(row.nonOverlappingOutcomes) && row.nonOverlappingOutcomes>=0)checks.push('finestre storiche disgiunte '+row.nonOverlappingOutcomes);
         if(Number.isSafeInteger(row.walkForwardCount) && row.walkForwardCount>=0)checks.push('verifiche fuori campione '+row.walkForwardCount);
         note=' Stima esplorativa'+(checks.length?' ('+checks.join(', ')+')':'')+'.';
        }
        add('   '+duration+' · '+eur(row.netEUR)+' ('+pct(row.netPct/100)+') su '+eur(row.capitalEUR)+', decimo percentile '+eur(row.p10EUR)+'.'+note);
       }else{
        add('   '+duration+' · stima indisponibile. '+clean(row?.reason||'Storico o prezzi insufficienti per questo orizzonte.'));
       }
      }
     }
    });
   }
  }
  add('','Classifiche a parità di capitale · 5.000 € per investimento');
  for(const [days,label] of periods)for(const [type,category] of [['etf','ETF'],['stock','Azioni']]){
   const rows=(snapshot.rankings||[]).filter(r=>r.assetType===type && r.horizonDays===days && Number.isFinite(r.netMeanEUR)).sort((a,b)=>b.netMeanEUR-a.netMeanEUR).slice(0,5);
   const coverage=snapshot.coverage?.rankGroups?.find(g=>g.assetType===type && g.horizonDays===days);
   add('','Top '+category+' · '+label+' · '+rows.length+' righe'+(Number.isInteger(coverage?.eligible)?' su '+coverage.eligible+' stime nella graduatoria':'')+'.');
   for(const [i,r] of rows.entries()){
    const quoteFresh=r.quoteStatus==='fresh' && Number.isFinite(r.quoteAt) && r.quoteAt<=at && at-r.quoteAt<=120000;
    add((i+1)+'. '+clean(r.name)+' ('+r.id+') · netto medio '+eur(r.netMeanEUR)+', decimo percentile '+eur(r.netP10EUR)+', probabilità simulata '+pct(r.probabilityGain)+'. '+
      (r.forecastSource==='screener_pg'?'Stima PG della scheda del '+when(r.sampledAt):'Stima AlgSto; quotazione del '+when(r.quoteAt??r.sampledAt))+' (Roma).'+
      (quoteFresh?' Lettera '+eur(r.askEUR)+', '+(r.eligibleForPurchase?'supera':'non supera')+' i filtri di acquisto.':' Prezzo di acquisto attuale da verificare.'));
   }
   if(!rows.length)add('Nessuna stima comparabile disponibile.');
  }
  add('','Le graduatorie si riferiscono agli strumenti valutati delle schede ETF selezione 2 e Azioni selezione 2. Gli scenari di riallocazione usano lotti interi, prezzi dei titoli senza dividendi, ipotesi fiscale italiana del 26% e bollo annuo dello 0,2%. Le stime dipendono dal modello e dai dati indicati.');
 }
 const news=review.news||[];
 if(news.length){add('','Notizie e fonti usate nella revisione');for(const n of news) add(clean(n.source)+' · '+clean(n.title)+' · '+when(typeof n.publishedAt==='string'?Date.parse(n.publishedAt):n.publishedAt)+' (Roma)  '+clean(n.url));}
 add('','TR Segnali · simulazione in sola lettura.');
 return output.join('\n')+'\n';
}
export async function writePortfolioReport(file,snapshot,review){
 const tmp=file+'.'+randomUUID()+'.tmp';
 try{await fs.writeFile(tmp,formatPortfolioReport(snapshot,review),{mode:0o600,flag:'wx'});await fs.rename(tmp,file);}
 finally{await fs.rm(tmp,{force:true});}
}
if(process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url){
 const [snapshotPath,reviewPath,outputPath]=process.argv.slice(2);
 if(!snapshotPath||!reviewPath||!outputPath)throw Error('Servono i percorsi dello snapshot, della revisione e del report di testo.');
 const [snapshot,review]=await Promise.all([snapshotPath,reviewPath].map(async p=>JSON.parse(await fs.readFile(p,'utf8'))));
 await writePortfolioReport(outputPath,snapshot,review);
}
