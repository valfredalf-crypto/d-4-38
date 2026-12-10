import {loadStableGrowthContext,emptyStableContext,filterStableSnapshot,stableFilterText,stableDecision} from './stable-growth-filter.mjs';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {comparisonArchiveTimeValid} from './mobile/segnali/switch-scenarios.mjs';

const periods=new Map([[7,'7 giorni'],[91,'3 mesi'],[365,'1 anno']]);
const targetPeriods=new Map([['1m','1 mese'],['3m','3 mesi'],['6m','6 mesi'],['1y','1 anno'],['3y','3 anni']]);
const amount=new Intl.NumberFormat('it-IT',{style:'currency',currency:'EUR'});
const probability=new Intl.NumberFormat('it-IT',{style:'percent',maximumFractionDigits:2});
const stamp=new Intl.DateTimeFormat('it-IT',{timeZone:'Europe/Rome',dateStyle:'short',timeStyle:'medium'});
const eur=value=>Number.isFinite(value)?amount.format(value):'n.d.';
const when=value=>Number.isFinite(value)?stamp.format(value):'n.d.';
const pct=value=>Number.isFinite(value)?probability.format(value):'n.d.';
const clean=s=>String(s??'').replace(/[\r\n\t]+/g,' ').trim();

const signedEUR=value=>Number.isFinite(value)&&value>0?'+'+eur(value):eur(value);
const estimate=(value,percent)=>eur(value)+(Number.isFinite(percent)?' ('+pct(percent/100)+')':'');

export function formatProposalTerms(scenario,{compact=false}={}){
 const rows=Array.isArray(scenario?.targetPerformance)?scenario.targetPerformance:[];
 return Array.from(targetPeriods,([key,label])=>{
  const row=rows.find(item=>item?.horizon===key),c=row?.comparison;
  const hasTarget=row?.status==='available' && Number.isFinite(row.netEUR);
  const hasPair=c?.status==='available' && [c.holdNetEUR,c.switchNetEUR,c.deltaEUR].every(Number.isFinite) &&
   Math.abs(c.switchNetEUR-c.holdNetEUR-c.deltaEUR)<=.031;
  let line=label;
  if(hasPair){
   if(Number.isFinite(c.baseEUR))line+=' · capitale totale netto previsto '+eur(c.baseEUR+c.switchNetEUR);
   line+=' · guadagno netto con il cambio '+estimate(c.switchNetEUR,c.switchNetPct)+
    ' · mantenendo '+estimate(c.holdNetEUR,c.holdNetPct)+
    ' · in più/in meno '+signedEUR(c.deltaEUR)+(Number.isFinite(c.deltaPct)?' ('+pct(c.deltaPct/100)+')':'');
  }else{
   if(c?.heldStatus==='available' && Number.isFinite(c.holdNetEUR))line+=' · mantenendo '+estimate(c.holdNetEUR,c.holdNetPct);
   line+=' · guadagno del cambio e differenza indisponibili';
   if(!compact)line+=' · '+clean(c?.targetReason||c?.heldReason||c?.reason||row?.reason||'La revisione non contiene una stima confrontabile per questa durata.');
  }
  if(key==='3y' && (hasTarget||hasPair||c?.heldStatus==='available')){
   line+=' · stima esplorativa';
   if(!compact && hasTarget && Number.isSafeInteger(row?.nonOverlappingOutcomes))line+=' ('+row.nonOverlappingOutcomes+' finestre storiche disgiunte)';
  }
  return line;
 });
}

export function formatPortfolioReport(snapshot,review,lastComplete=null,stableContext=null){
 const at=review.asOf;stableContext??=emptyStableContext(at);const originalSnapshot=snapshot;snapshot=filterStableSnapshot(snapshot,stableContext);
 // Keep separately dated archived comparisons readable in the text, never in the current export proposals.
 for(const position of snapshot?.reallocation?.byPosition||[])for(const group of position.horizons||[]){const old=originalSnapshot?.reallocation?.byPosition?.find(p=>p.fromId===position.fromId)?.horizons?.find(g=>g.horizonDays===group.horizonDays)?.lastComparison;if(old&&comparisonArchiveTimeValid(old,at))group.lastComparison=structuredClone(old);}
 const positions=snapshot?.positions||[];
 const output=['TR Segnali · Revisione del portafoglio',when(at)+' (Roma)',''];
 const add=(...lines)=>output.push(...lines);
 add(stableFilterText(stableContext),'');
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
     ', differenza media '+eur(best.incrementalEUR)+' rispetto a mantenere. '+(best.decision==='conditional_review'?'Cambio da valutare.':'Il modello non ha confermato un vantaggio del cambio.'));
    add(...formatProposalTerms(best).map(line=>'   '+line));
   }
   for(const p of positions){
    const group=snapshot.reallocation?.byPosition?.find(entry=>entry.fromId===p.id)?.horizons?.find(entry=>entry.horizonDays===days);
    const targets=new Set();
    const reference=group && !group.scenarios?.length && group.lastComparison?.status==='last_observed' && comparisonArchiveTimeValid(group.lastComparison,at) ? group.lastComparison : null;
    const rows=(reference?.scenarios||group?.scenarios||[]).filter(row=>row.fromId===p.id && row.horizonDays===days && row.toId!==p.id && Number.isFinite(row.incrementalEUR))
     .sort((a,b)=>b.incrementalEUR-a.incrementalEUR).filter(row=>{if(targets.has(row.toId))return false;targets.add(row.toId);return true;}).slice(0,3);
    add('',clean(p.name)+' ('+p.id+') · '+(rows.length?(reference?'Previsioni precedenti':group.decision==='conditional_review'?'Valuta il cambio':'Mantieni'):'Confronto indisponibile')+' · '+rows.length+' alternative.');
    if(!rows.length){add(clean(group?.reason||snapshot.reallocation?.scenarioCoverage?.reason||'Mancano dati confrontabili.'));continue;}
    if(reference)add('ARCHIVIO: queste alternative non sono proposte correnti e non hanno superato il filtro settimanale di questa revisione.','Previsioni calcolate il '+when(reference.sampledAt)+' (Roma), con i prezzi originali indicati sotto. Quotazioni da aggiornare.');
    rows.forEach((r,i)=>{
     add((i+1)+'. '+clean(r.toName)+' ('+r.toId+'). '+(reference?'Vendita simulata: ':'Vendi ')+r.sellQty+' a '+eur(r.sellBidEUR)+' = '+eur(r.amountEUR)+'. '+(reference?'Acquisto simulato: ':'Acquista ')+r.buyQty+' a '+eur(r.buyAskEUR)+' = '+eur(r.buyValueEUR)+'.',
      '   Netto atteso sulla quota: mantenendo '+eur(r.holdNetEUR)+', cambiando '+eur(r.switchNetEUR)+', differenza '+eur(r.incrementalEUR)+'.',
      '   Differenza nelle ipotesi fiscali da '+eur(r.deltaMinEUR)+' a '+eur(r.deltaMaxEUR)+'. Decimo percentile: mantenendo '+eur(r.holdP10EUR)+', cambiando '+eur(r.switchP10EUR)+'.',
      '   '+(reference?'Commissioni nella simulazione ':'Commissioni oggi ')+eur(r.feesNowEUR)+', saldo residuo ipotizzato '+eur(r.cashAfterEUR)+'. Prezzi del '+when(r.quoteAt)+' (Roma).'+
      (r.taxBasisKnown?'':reference?' Stime centrali con plusvalenza tassabile nulla alla vendita simulata.':' Stime centrali con plusvalenza tassabile nulla alla vendita di oggi.')+
      (r.quantityKnown?'':' Quantità vendibile da verificare.')+
      (r.saleVenueConfirmed===false?' Sede di vendita sul conto da confermare.':'')+
      (r.cashReserveTargetMet===false?' Riserva del 5% non raggiunta in tutte le ipotesi fiscali.':''));
     if(!Number.isFinite(r.quoteAt)||at-r.quoteAt>120000)add('   Quotazioni scadute alla redazione del rapporto. Confronto riferito ai prezzi e all’ora sopra indicati.');
     if(Number.isFinite(r.saleProceedsEUR)){
      add('   Capitale liberato dalla vendita '+eur(r.saleProceedsEUR)+' dopo '+eur(r.saleFeeEUR)+' di commissione e '+eur(r.saleTaxEUR)+' di imposta stimata. Reinvestiti '+eur(r.buyCapitalEUR)+' inclusa commissione di acquisto. Residuo della vendita '+eur(r.residualCashEUR)+'.');
      if(!r.taxBasisKnown && [r.saleProceedsMinEUR,r.saleProceedsMaxEUR].every(Number.isFinite))add('   In base al costo fiscale, il ricavo netto della vendita può variare da '+eur(r.saleProceedsMinEUR)+' a '+eur(r.saleProceedsMaxEUR)+'.');
     }
     add('   Il capitale totale netto previsto comprende il valore finale dell’investimento e la liquidità residua del ricavo della vendita. Ogni proposta è un’alternativa indipendente.');
     add('   Stima di prezzo. Dividendi monetari e interessi sulla liquidità esclusi.');
     add('   Guadagni netti dopo imposte e costi di vendita e acquisto, compresa la liquidità residua. Tutte le percentuali tra parentesi sono sul valore delle quote del titolo da vendere.');
     const pair=r.targetPerformance?.find(item=>item?.comparison?.status==='available')?.comparison;
     if(pair) add('   Base di confronto '+eur(pair.baseEUR)+'. Prezzo del titolo attuale del '+when(pair.fromQuoteAt)+' e del nuovo titolo del '+when(pair.toQuoteAt)+' (Roma).');
     add(...formatProposalTerms(r).map(line=>'   '+line));
    });
   }
  }
  const conditional=Array.isArray(review.conditionalAlternatives)?review.conditionalAlternatives:[];
  if(conditional.length){
   add('','Migliori alternative condizionali del modello per ciascuna posizione',
    'Sono ipotesi da approfondire, non proposte di acquisto corrente: trend settimanale Trade Republic non verificato. I riferimenti su 5.000 € non sono scalati al capitale liberato dalla vendita.');
   for(const group of conditional){
    if(!positions.some(p=>p.id===group.fromId))continue;
    add('',clean(group.fromName)+' ('+group.fromId+') · valore osservato '+eur(group.marketValueEUR)+
     ' · '+(group.taxBasisKnown?'base fiscale presente':'base fiscale sconosciuta')+
     ' · '+(group.quantityKnown?'quantità presente':'quantità vendibile da verificare')+'.');
    if(!group.alternatives?.length){add('Nessuna quotazione e stima recente comparabile per indicare un ISIN alternativo in questa fascia.');continue;}
    for(const [i,item] of group.alternatives.slice(0,3).entries()){
     if(item.toId===group.fromId)continue;
     add((i+1)+'. '+clean(item.toName)+' ('+item.toId+') · '+clean(item.sourceScreen)+
      ' · quotazione del '+when(item.quoteAt)+' (Roma).');
     if(item.kind==='paired_sale_model'){
      const r=item.comparison;
      add('   Confronto condizionale sul lotto: vendita '+r.sellQty+' quote a '+eur(r.sellBidEUR)+' = '+eur(r.amountEUR)+
       '; acquisto '+r.buyQty+' quote a '+eur(r.buyAskEUR)+' = '+eur(r.buyValueEUR)+'.',
       '   Capitale netto liberato '+eur(r.saleProceedsEUR)+', reinvestito '+eur(r.buyCapitalEUR)+
       ', residuo '+eur(r.residualCashEUR)+', commissioni immediate '+eur(r.feesNowEUR)+'.',
       '   Differenza media rispetto a mantenere sulla scadenza '+(periods.get(r.horizonDays)||r.horizonDays+' giorni')+
       ': '+signedEUR(r.incrementalEUR)+'. '+(r.taxBasisKnown?'Base fiscale disponibile.':'Base fiscale ignota: ipotesi centrale senza plusvalenza tassabile alla vendita.')+
       ' Decimo percentile del cambio '+eur(r.switchP10EUR)+'.');
      add(...formatProposalTerms(r).map(line=>'   '+line));
     }else{
      add('   Riferimento del modello su 5.000 € nuovi a 1 anno: netto medio '+eur(item.netMeanEUR)+
       ', decimo percentile '+eur(item.netP10EUR)+', probabilità simulata '+pct(item.probabilityGain)+
       '. Denaro '+eur(item.bidEUR)+' / lettera '+eur(item.askEUR)+' '+item.currency+' su '+item.exchange+'.',
       '   Ordine dei riferimenti: media netta, rischio P10, probabilità e concentrazione della posizione; settore e area geografica sono dedotti solo dal nome. Correlazione non misurata.',
       '   Guadagno netto sul ricavo della vendita e differenza rispetto a mantenere: non calcolabili senza due curve e lotti confrontabili nella stessa revisione.',
       '   1 mese: n.d. · 3 mesi: n.d. · 6 mesi: n.d. · 1 anno: solo riferimento standard da 5.000 € · 3 anni: n.d.');
     }
    }
   }
  }
  add('','Classifiche a parità di capitale · 5.000 € per investimento');
  for(const [days,label] of periods)for(const [type,category] of [['etf','ETF'],['stock','Azioni']]){
   const rows=(snapshot.rankings||[]).filter(r=>r.assetType===type && r.horizonDays===days && Number.isFinite(r.netMeanEUR)).sort((a,b)=>b.netMeanEUR-a.netMeanEUR).slice(0,5);
   const coverage=snapshot.coverage?.rankGroups?.find(g=>g.assetType===type && g.horizonDays===days);
   add('','Top '+category+' · '+label+' · '+rows.length+' righe'+(Number.isInteger(coverage?.eligible)?' su '+coverage.eligible+' stime nella graduatoria':'')+'.');
   for(const [i,r] of rows.entries()){
    const quoteFresh=r.quoteStatus==='fresh' && Number.isFinite(r.quoteAt) && r.quoteAt<=at && at-r.quoteAt<=120000;
    const trend=stableDecision(stableContext,r.id,r.exchange||'TIB'),weekly=trend.metrics;
    add((i+1)+'. '+clean(r.name)+' ('+r.id+') · netto medio '+eur(r.netMeanEUR)+', decimo percentile '+eur(r.netP10EUR)+', probabilità simulata '+pct(r.probabilityGain)+'. '+
      (r.forecastSource==='screener_pg'?'Stima PG della scheda del '+when(r.sampledAt):'Stima AlgSto; quotazione del '+when(r.quoteAt??r.sampledAt))+' (Roma).'+
      (quoteFresh?' Lettera '+eur(r.askEUR)+', '+(r.eligibleForPurchase?'supera':'non supera')+' i filtri di acquisto.':' Prezzo di acquisto attuale da verificare.')+
      (trend.eligible&&weekly?' Trend TR 5 giorni: '+weekly.returnPct.toFixed(2)+'%, arretramento max '+weekly.maxDrawdownPct.toFixed(2)+'%, Ulcer '+weekly.ulcerPct.toFixed(2)+'%, '+weekly.observations+' barre su '+weekly.substantialDates+' giornate.':' Trend TR 5 giorni: '+clean(trend.reason)+'.'));
   }
   if(!rows.length)add('Nessuna stima comparabile disponibile.');
  }
  const reference=review.referenceTopFive;
  add('','Graduatoria descrittiva prima del filtro settimanale · 1 anno · 5.000 € per investimento',
   'Queste stime del modello non sono proposte di acquisto: trend settimanale Trade Republic non verificato. La graduatoria corrente idonea all’acquisto resta quella filtrata sopra.');
  for(const [type,category] of [['etf','ETF'],['stock','Azioni']]){
   const rows=Array.isArray(reference?.rows?.[type])?reference.rows[type].slice(0,5):[];
   add('Top '+category+' descrittiva · '+rows.length+' strumenti.'+(rows.length<5?' Campione inferiore a cinque per i controlli disponibili.':''));
   for(const row of rows)add(row.rank+'. '+clean(row.name)+' ('+row.isin+') · netto medio atteso '+eur(row.netMeanEUR)+
    ', decimo percentile '+eur(row.netP10EUR)+', probabilità simulata '+pct(row.probabilityGain)+
    '. Lettera '+eur(row.askEUR)+' '+row.currency+' su '+row.exchange+' alle '+when(row.quoteAt)+' (Roma). '+clean(row.purchaseReason)+'.');
  }
  if(!reference?.rows?.etf?.length&&!reference?.rows?.stock?.length)add('Nessuna stima descrittiva con book e modello recenti in questo ciclo.');
  add('','Le graduatorie si riferiscono agli strumenti valutati delle schede ETF selezione 2 e Azioni selezione 2. Gli scenari di riallocazione usano lotti interi, prezzi dei titoli senza dividendi, ipotesi fiscale italiana del 26% e bollo annuo dello 0,2%. Nel confronto marginale sulla vendita parziale, la chiusura futura delle quote residue del titolo originario richiede un ordine in entrambi i casi. Il cambio include anche il costo di chiusura del nuovo titolo. La liquidità residua resta al valore nominale. Includere dividendi monetari e interessi potrebbe cambiare la classifica. Le stime dipendono dal modello e dai dati indicati.');
 }
 if(lastComplete){
  add('','Ultima analisi completa',when(lastComplete.generatedAt)+' (Roma) · '+clean(lastComplete.id),
   'ARCHIVIO: queste simulazioni non sono proposte correnti e non hanno superato il filtro settimanale di questa revisione. Usano il portafoglio osservato il '+when(lastComplete.source.collectedAt)+' e i prezzi alle ore indicate.');
  for(const position of lastComplete.reallocation.byPosition){
   for(const group of position.horizons){
    if(!group.scenarios?.length)continue;
    add('',clean(position.fromName)+' ('+position.fromId+') · selezione a '+(periods.get(group.horizonDays)||group.horizonDays+' giorni'));
    for(const row of group.scenarios){
     add(clean(row.toName)+' ('+row.toId+') · vendita simulata '+row.sellQty+' quote per '+eur(row.amountEUR)+', acquisto '+row.buyQty+' per '+eur(row.buyValueEUR)+'. Prezzi del '+when(row.quoteAt)+' (Roma).');
     if(!row.taxBasisKnown)add('   Base fiscale sconosciuta. Ipotesi centrale senza plusvalenza alla vendita. Differenza nelle ipotesi fiscali da '+eur(row.deltaMinEUR)+' a '+eur(row.deltaMaxEUR)+'.');
     add(...formatProposalTerms(row).map(line=>'   '+line));
    }
   }
  }
 }
 const news=review.news||[];
 if(news.length){add('','Notizie e fonti usate nella revisione');for(const n of news) add(clean(n.source)+' · '+clean(n.title)+' · '+when(typeof n.publishedAt==='string'?Date.parse(n.publishedAt):n.publishedAt)+' (Roma)  '+clean(n.url));}
 add('','TR Segnali · simulazione in sola lettura.');
 return output.join('\n')+'\n';
}
export async function writePortfolioReport(file,snapshot,review,lastComplete=null,stableContext=null){
 stableContext??=await loadStableGrowthContext(path.resolve(path.dirname(file),'../../..'),review.asOf);
 const tmp=file+'.'+randomUUID()+'.tmp';
 try{await fs.writeFile(tmp,formatPortfolioReport(snapshot,review,lastComplete,stableContext),{mode:0o600,flag:'wx'});await fs.rename(tmp,file);}
 finally{await fs.rm(tmp,{force:true});}
}
if(process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url){
 const [snapshotPath,reviewPath,outputPath]=process.argv.slice(2);
 if(!snapshotPath||!reviewPath||!outputPath)throw Error('Servono i percorsi dello snapshot, della revisione e del report di testo.');
 const [snapshot,review]=await Promise.all([snapshotPath,reviewPath].map(async p=>JSON.parse(await fs.readFile(p,'utf8'))));
 await writePortfolioReport(outputPath,snapshot,review);
}
