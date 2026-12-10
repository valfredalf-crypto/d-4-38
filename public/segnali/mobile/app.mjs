import {alternativeText} from '../observed-action.mjs';
import {snapshotState,reviewSourceLinks} from './snapshot.mjs';
import {getSnapshot,getAlerts,getTransferProgress,getReportData,clearPrivateData,migrateLegacyAlerts,getClassifications,setClassification} from './storage.mjs?v=report-import4';
import {buildBalancedPlan,positionClass} from './balanced-plan.mjs';
const $=id=>document.getElementById(id);
const euro=v=>Number.isFinite(v)?new Intl.NumberFormat('it-IT',{style:'currency',currency:'EUR',maximumFractionDigits:2}).format(v):'n.d.';
const units=v=>new Intl.NumberFormat('it-IT',{maximumFractionDigits:8}).format(v);
const unitEuro=v=>new Intl.NumberFormat('it-IT',{style:'currency',currency:'EUR',minimumFractionDigits:2,maximumFractionDigits:6}).format(v);
const percent=v=>Number.isFinite(v)?new Intl.NumberFormat('it-IT',{maximumFractionDigits:1}).format(v)+'%':'n.d.';
const when=t=>Number.isFinite(t)?new Date(t).toLocaleString('it-IT',{day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'}):'ora non disponibile';
const node=(tag,text,className)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=String(text);if(className)e.className=className;return e;};
const empty=(parent,text)=>parent.replaceChildren(node('p',text,'empty'));
let snapshot=null,registration=null,classifications={},displayedFreshness=null,nextQuoteExpiry=Infinity,nextScenarioExpiry=Infinity;
let reportData=null,currentSnapshot=null,viewingArchive=false,preferArchive=false;
const displayState=()=>viewingArchive?{...snapshotState(snapshot),status:'archive',label:'Portafoglio archiviato',canUseProposals:false}:snapshotState(snapshot);
function renderArchiveControl(){
 let root=$('report-sync-state');
 if(!root){root=node('div');root.id='report-sync-state';$('sync-detail').after(root);}
 root.replaceChildren();
 const full=reportData?.report,old=reportData?.archivedSnapshot;
 if(full)root.append(node('p','Rapporto completo del '+when(full.report.asOf)+' importato su questo dispositivo il '+when(full.receivedAt)+'. '+
  (full.archive?.status==='local_mirror_verified'?'Copia riletta e verificata nella cartella Drive del PC.':'Archivio Drive in attesa; copia ricevuta dal PC.'),'meta'));
 if(viewingArchive)root.append(node('p','ARCHIVIO · Posizioni osservate il '+when(snapshot?.source?.collectedAt)+'. Non confermano il portafoglio attuale; occorre una nuova lettura dal PC.','notice'));
 if(old&&currentSnapshot){
  const b=node('button',viewingArchive?'Torna al portafoglio più recente':'Mostra portafoglio archiviato del '+when(old.source.collectedAt),'secondary');
  b.type='button';b.onclick=()=>{preferArchive=!viewingArchive;refresh().catch(showError);};root.append(b);
 }
}
function tab(name){if(!['portfolio','reallocate','rankings','alerts'].includes(name))name='portfolio';for(const el of document.querySelectorAll('.tab'))el.hidden=el.id!==name;for(const b of document.querySelectorAll('nav button'))b.setAttribute('aria-selected',String(b.dataset.tab===name));}
document.querySelectorAll('nav button').forEach(b=>b.onclick=()=>tab(b.dataset.tab));
function metric(parent,label,value){const d=node('div');d.append(node('span',label),node('strong',value));parent.append(d);}
function renderPortfolio(){
  const state=displayState();displayedFreshness=state.status;$('sync-status').textContent=state.label;renderArchiveControl();
  $('sync-status').className=state.status==='fresh'?'positive':'';
  if(!snapshot){$('sync-detail').textContent='Il portafoglio viene letto dalla sessione Trade Republic del tuo PC.';$('portfolio-count').textContent='';$('portfolio-value').textContent='—';$('cash-value').textContent='—';$('cash-note').hidden=true;$('concentration-note').textContent='';$('portfolio-note').textContent='Nessun dato di esempio: attendi la prima sincronizzazione o importa un export compatibile.';empty($('positions'),'Il telefono non ha ancora ricevuto le tue posizioni.');return;}
  $('sync-detail').textContent='Dati del '+when(snapshot.source.collectedAt)+' · inviati '+when(snapshot.generatedAt)+(snapshot.source.portfolioComplete===true?'':' · copertura non confermata');
  const pos=snapshot.positions,known=pos.filter(p=>Number.isFinite(p.marketValueEUR));
  if(!$('import-status').textContent)$('import-status').textContent='Su questo dispositivo sono già presenti '+pos.length+' posizioni, dati del '+when(snapshot.source.collectedAt)+'.';
  $('portfolio-count').textContent=pos.length+' posizioni';
  $('portfolio-value').textContent=known.length===pos.length && (pos.length>0 || snapshot.source.portfolioComplete===true)?euro(known.reduce((s,p)=>s+p.marketValueEUR,0)):'n.d.';
  $('cash-value').textContent=euro(snapshot.cashEUR);
  const debit=Number.isFinite(snapshot.cashEUR) && snapshot.cashEUR<0;
  $('cash-note').hidden=!debit;
  $('cash-note').textContent=debit?'Disponibile per acquisti dal saldo: '+euro(0):'';
  $('positions').replaceChildren();
  for(const p of pos){const row=node('article',undefined,'item'),head=node('div',undefined,'item-head'),left=node('div');left.append(node('h3',p.name || p.id),node('div',p.id+' · '+({stock:'Azione',etf:'ETF',crypto:'Crypto'}[p.assetType || p.type] || 'Strumento'),'meta'));head.append(left,node('strong',euro(p.marketValueEUR),'amount'));row.append(head,node('div','Quantità: '+(Number.isFinite(p.quantity)?p.quantity.toLocaleString('it-IT',{maximumFractionDigits:8}):'n.d.')+' · costo fiscale: '+(p.costBasisKnown===true?euro(p.unitCostBasisEUR)+' / unità':'da verificare'),'meta'));$('positions').append(row);}
  const observedTotal=known.reduce((sum,p)=>sum+p.marketValueEUR,0),largest=observedTotal>0 && known.length===pos.length?known.reduce((a,b)=>a.marketValueEUR>=b.marketValueEUR?a:b):null;
  $('concentration-note').textContent=largest?'Concentrazione delle sole posizioni rilevate: '+(largest.name || largest.id)+' pesa '+percent(largest.marketValueEUR/observedTotal*100)+'. Il denominatore esclude liquidità e strumenti non rilevati. È una misura descrittiva, non un ordine di vendita.':'';
  if(!pos.length)empty($('positions'),snapshot.source.portfolioComplete===true?'Nessuna posizione nello snapshot ricevuto.':'Nessuna posizione disponibile: il portafoglio completo non è stato confermato.');
  $('portfolio-note').textContent=viewingArchive?'Portafoglio storico: quantità, prezzi e previsioni conservano le date originali. Non è una verifica delle posizioni attuali.':state.status==='stale'?'Questo snapshot ha più di 15 minuti. Le proposte non vanno considerate aggiornate. Il PC deve essere acceso, connesso e con la sessione Trade Republic disponibile.':snapshot.source.portfolioComplete===true?'Posizioni importate dalla sessione del PC. Il saldo e i costi fiscali restano n.d. se la fonte non li fornisce.':'Il PC non ha confermato un portafoglio completo: nessuna proposta quantitativa viene presentata come eseguibile.';
}
function adjustmentText(target){
  const lo=target.adjustmentMinEUR,hi=target.adjustmentMaxEUR;
  if(lo===hi)return hi>0?'Quota da aumentare di '+euro(hi):hi<0?'Quota da ridurre di '+euro(-hi):'Peso già coerente con questo obiettivo indicativo.';
  if(lo>0)return 'Quota da aumentare fra '+euro(lo)+' e '+euro(hi)+', secondo la parte ancora non classificata.';
  if(hi<0)return 'Quota da ridurre fra '+euro(-hi)+' e '+euro(-lo)+', secondo la parte ancora non classificata.';
  return 'Direzione e importo da determinare: classifica prima la parte sconosciuta.';
}
function renderIndicativePlan(){
  const root=$('balanced-plan'),choices=$('classification-controls');root.replaceChildren();choices.replaceChildren();
  const p=buildBalancedPlan(snapshot,classifications);if(viewingArchive&&p.status!=='missing'&&p.status!=='unavailable')p.status='stale';
  if(['missing','unavailable'].includes(p.status)){empty(root,p.reason);return;}
  root.append(node('p',(p.status==='stale'?'DA AGGIORNARE · ':'')+'Valori osservati del '+when(p.asOf)+' · base '+euro(p.totalObservedEUR),'notice'));
  root.append(node('p',p.note,'meta'));
  const metrics=node('div',undefined,'metrics');for(const target of p.targets)metric(metrics,target.label+' · '+target.targetPct+'%',euro(target.targetEUR));root.append(metrics);
  root.append(node('p','Parte non classificata: '+euro(p.unclassifiedEUR)+' ('+percent(p.unclassifiedPct)+'). La liquidità e gli strumenti non rilevati restano fuori da questo confronto.','meta'));
  for(const target of p.targets){const card=node('article',undefined,'item');card.append(node('h3',target.label),node('p','Quota classificata attuale: '+euro(target.classifiedEUR)+' ('+percent(target.classifiedPct)+').'),node('p',adjustmentText(target)));root.append(card);}
  if(p.otherEUR>0)root.append(node('p','Altre esposizioni classificate: '+euro(p.otherEUR)+'. Lo scenario 60/40 non assegna loro un peso-obiettivo; non ne deriva una vendita automatica.','notice'));
  root.append(node('p','Costi di esecuzione, imposte e vantaggio netto: non calcolati. Questi importi sono scostamenti di esposizione prima dei costi, non quantità da ordinare. L’orizzonte e gli strumenti concreti vanno definiti prima di decidere.','notice'));
  if(p.status==='stale')root.append(node('p','Lo scenario si riferisce ai dati vecchi indicati sopra: attendi un nuovo snapshot prima di usarlo.','notice'));
  const unresolved=snapshot.positions.filter(pos=>positionClass(pos).source==='unclassified');
  if(!unresolved.length)return;
  choices.append(node('p','Assegna una classe ai fondi o strumenti non riconosciuti. La scelta resta soltanto su questo telefono, ricordata per identificatore; verifica la composizione reale del prodotto.','meta'));
  for(const pos of unresolved){const label=node('label',pos.name || pos.id,'classification-choice'),select=node('select');select.setAttribute('aria-label','Classe di '+(pos.name || pos.id));
    for(const [value,title]of [['unknown','Non classificato / composizione mista'],['equity','Azionario / ETF azionario'],['bond','Obbligazionario / ETF obbligazionario'],['other','Crypto / altra esposizione']]){const option=node('option',title);option.value=value;select.append(option);}
    select.value=classifications[pos.id]?.assetClass || 'unknown';select.onchange=async()=>{try{await setClassification(pos.id,select.value);classifications=await getClassifications();renderIndicativePlan();}catch(e){showError(e);}};label.append(select);choices.append(label);}
}

const fundedPeriods=new Map([[7,'7 giorni'],[91,'3 mesi'],[365,'1 anno'],[1095,'3 anni · stima esplorativa']]);
const missingThreeYears='Nessuna stima verificata a 3 anni.';
const targetHorizons=[['1m','1 mese'],['3m','3 mesi'],['6m','6 mesi'],['1y','1 anno'],['3y','3 anni']];
const signedEuroFormat=new Intl.NumberFormat('it-IT',{style:'currency',currency:'EUR',signDisplay:'exceptZero'});
const signedPctFormat=new Intl.NumberFormat('it-IT',{minimumFractionDigits:2,maximumFractionDigits:2,signDisplay:'exceptZero'});
const signedEuro=value=>signedEuroFormat.format(value);
const signedPct=value=>signedPctFormat.format(value)+'%';
function showTargetPerformance(card,scenario,historical=false){
  const box=node('section',undefined,'target-performance');
  const details=node('details',undefined,'forecast-detail');details.append(node('summary','Dettagli su costi, rischi e titolo acquistato'));
  const records=Array.isArray(scenario.targetPerformance)?scenario.targetPerformance:[];
  const evidence=records.find(x=>x?.comparison?.status==='available')?.comparison||{};
  const funds=key=>Number.isFinite(scenario[key])?scenario[key]:evidence[key];
  const gross=Number.isFinite(scenario.amountEUR)?scenario.amountEUR:evidence.baseEUR;
  const lot=Number.isFinite(scenario.buyQty)&&Number.isFinite(scenario.buyAskEUR)?scenario.buyQty*scenario.buyAskEUR+1:null;
  const capital=Number.isFinite(funds('buyCapitalEUR'))?funds('buyCapitalEUR'):lot;
  const released=funds('saleProceedsEUR'),minimum=funds('saleProceedsMinEUR'),maximum=funds('saleProceedsMaxEUR');
  const current=scenario.fromName||scenario.fromId||'',target=scenario.toName||scenario.toId||scenario.name||'';
  const qty=Number.isFinite(scenario.sellQty)?units(scenario.sellQty)+' unità di ':'';
  if(gross>0 && capital>0){
    const sellLabel=current+(scenario.fromId?' ('+scenario.fromId+')':'');
    const buyLabel=target+(scenario.toId?' ('+scenario.toId+')':'');
    box.append(node('p',(historical?'Vendita simulata nello storico · ':'Vendita ipotizzata · ')+qty+sellLabel+' per '+euro(gross)+
      (Number.isFinite(released)?', ricavo netto '+euro(released):'')+'. Acquisto di '+
      (Number.isFinite(scenario.buyQty)?units(scenario.buyQty)+' unità di ':'')+buyLabel+' per '+euro(capital)+' complessivi.'));
  }
  box.append(node('p','Importi dopo costi e imposte. Le percentuali tra parentesi si riferiscono al valore delle quote da vendere'+(gross>0?' ('+euro(gross)+').':'.'),'meta'));
  box.append(node('p','Stima di prezzo. Dividendi monetari e interessi sulla liquidità esclusi.','meta'));
  if(scenario.taxBasisKnown===false)box.append(node('p','Costo fiscale sconosciuto: la stima ipotizza zero plusvalenza sulla vendita.','meta'));
  const scroll=node('div',undefined,'forecast-scroll');scroll.tabIndex=0;scroll.setAttribute('role','region');scroll.setAttribute('aria-label','Guadagni netti a cinque orizzonti');
  const table=node('table',undefined,'primary-net-table'),head=table.createTHead().insertRow(),first=node('th','Scenario');first.scope='col';head.append(first);
  const fields=[['total','Capitale totale netto previsto'],['switch','Guadagno netto con il cambio'],['hold','Guadagno netto mantenendo'],['delta','In più / in meno rispetto a mantenere']];
  const body=table.createTBody(),matrix=new Map();
  for(const [key,label] of fields){const row=body.insertRow(),th=node('th',label);th.scope='row';row.dataset.metric=key;row.append(th);matrix.set(key,row);}
  const sourceNotes=new Map(),targetRows=[],notes=new Map();
  const note=(map,message,period)=>{if(!map.has(message))map.set(message,[]);map.get(message).push(period);};
  const agrees=(a,b)=>Number.isFinite(a)&&Number.isFinite(b)&&a>0&&Math.abs(a-b)<=.021;
  const validPair=(amount,pct,base)=>Number.isFinite(amount)&&Number.isFinite(pct)&&base>0&&Math.abs(amount*100/base-pct)<=.015+.5/base;
  const now=Date.now();
  for(const [key,label] of targetHorizons){
    const r=records.find(x=>x?.horizon===key),c=r?.comparison;
    const th=node('th',label);th.scope='col';th.dataset.horizon=key;head.append(th);
    if(r?.quality==='exploratory'||(key==='3y'&&(c?.heldStatus==='available'||c?.status==='available'))){
      th.append(node('small','Esplorativa','meta'));
      if(Number.isSafeInteger(r.walkForwardCount))note(sourceNotes,'Verifiche fuori campione: '+r.walkForwardCount+'.',label);
      if(Number.isSafeInteger(r.nonOverlappingOutcomes))note(sourceNotes,'Intervalli storici non sovrapposti: '+r.nonOverlappingOutcomes+'.',label);
    }
    const targetOK=r?.status==='available'&&agrees(r.capitalEUR,capital)&&validPair(r.netEUR,r.netPct,capital);
    targetRows.push([label,targetOK?signedEuro(r.netEUR)+' ('+signedPct(r.netPct)+')':'N/D · '+(r?.reason||c?.targetReason||'Stima per il lotto acquistato non disponibile.')]);
    const baseOK=agrees(c?.baseEUR,gross),full=c?.status==='available'&&baseOK;
    const held=(full||c?.heldStatus==='available'&&baseOK)&&validPair(c.holdNetEUR,c.holdNetPct,c.baseEUR);
    const switched=full&&validPair(c.switchNetEUR,c.switchNetPct,c.baseEUR);
    const diff=held&&switched&&validPair(c.deltaEUR,c.deltaPct,c.baseEUR)&&Math.abs(c.switchNetEUR-c.holdNetEUR-c.deltaEUR)<=.025;
    const add=(field,available,amount,pct)=>{
      const cell=matrix.get(field).insertCell();cell.dataset.horizon=key;
      if(!available){cell.textContent='N/D';return;}
      if(field==='delta'&&amount!==0)cell.classList.add(amount<0?'negative':'positive');
      cell.append(node('strong',field==='total'?euro(amount):signedEuro(amount)),node('span',' ('+signedPct(pct)+')'));
    };
    add('total',switched,switched?c.baseEUR+c.switchNetEUR:null,c?.switchNetPct);
    add('switch',switched,c?.switchNetEUR,c?.switchNetPct);add('hold',held,c?.holdNetEUR,c?.holdNetPct);add('delta',diff,c?.deltaEUR,c?.deltaPct);
    if(key==='3y'&&!held&&!switched)note(notes,missingThreeYears,label);
    if(!diff)note(notes,(held?'Cambio e differenza':'Confronto')+' · '+(c?.targetReason||c?.heldReason||c?.reason||(full?'Valori incoerenti.':'Stima comparabile non presente.')),label);
    const src=c?.fromQuoteAt,dst=c?.toQuoteAt??r?.quoteAt,srcFit=c?.fromFitAt,dstFit=c?.toFitAt??r?.fitAt;
    if([src,dst,srcFit,dstFit].some(Number.isFinite)){
      const validTo=Math.min(Number.isFinite(c?.validUntil)?c.validUntil:Infinity,Number.isFinite(src)?src+120000:-Infinity,Number.isFinite(dst)?dst+120000:-Infinity);
      const live=!historical&&src<=now&&dst<=now&&validTo>now;if(live)nextScenarioExpiry=Math.min(nextScenarioExpiry,validTo);
      note(sourceNotes,(live?'Quotazioni entro 2 minuti':'Confronto storico o quotazioni da aggiornare')+'. Titolo detenuto: book '+when(src)+', modello '+when(srcFit)+'. Titolo acquistato: book '+when(dst)+', modello '+when(dstFit)+'.',label);
    }
  }
  scroll.append(table);box.append(scroll,node('p','Il capitale totale è il valore finale del lotto, inclusa la liquidità residua. Scorri per vedere tutte le durate.','meta'));
  const money=[];
  for(const [title,value] of [['Vendita lorda',gross],['Commissione sulla vendita',funds('saleFeeEUR')],['Imposta ipotizzata',funds('saleTaxEUR')],['Ricavo netto disponibile',released],['Reinvestito, commissione inclusa',capital],['Liquidità residua',funds('residualCashEUR')]])if(Number.isFinite(value))money.push(title+' '+euro(value));
  if(money.length)details.append(node('p',money.join(' · '),'meta'));
  if(scenario.taxBasisKnown===false&&Number.isFinite(minimum)&&Number.isFinite(maximum))details.append(node('p','Ricavo netto disponibile nelle ipotesi fiscali da '+euro(minimum)+' a '+euro(maximum)+'.','meta'));
  details.append(node('h4','Solo titolo acquistato'),node('p','Guadagno netto sul capitale reinvestito'+(capital>0?' di '+euro(capital):'')+', commissione di acquisto inclusa.','meta'));
  for(const [label,result] of targetRows)details.append(node('p',label+' · '+result,'meta'));
  for(const map of [notes,sourceNotes])for(const [message,periods] of map)details.append(node('p',periods.join(', ')+' · '+message,'meta'));
  box.append(details);card.append(box);return details;
}

function addSwitchDetail(card,r,key,opened,now,historical=false){
  const dateNote=historical?' nella simulazione':' oggi';
  const detail=showTargetPerformance(card,r,historical);
  detail.dataset.key=key+'-risk';detail.open=opened.has(detail.dataset.key);
  if(r.saleVenueConfirmed===false)detail.append(node('p','La quotazione TIB in euro è osservata. Va confermata la possibilità di vendere su questa sede dal conto.','meta'));
  if(r.cashReserveTargetMet===false)detail.append(node('p','La liquidità dopo il cambio resta sotto l’obiettivo del profilo'+(Number.isFinite(r.cashAfterEUR)?' ('+euro(r.cashAfterEUR)+')':'')+'.','meta'));
  if(r.quantityKnown===false)detail.append(node('p','Lotto simulato. Verifica nell’app la quantità effettivamente posseduta.','meta'));
  if(Number.isFinite(r.quoteAt)){
    const expiry=r.quoteAt+120000,recent=!historical && r.quoteAt<=now && now<expiry;
    if(recent)nextScenarioExpiry=Math.min(nextScenarioExpiry,expiry);
    detail.append(node('p','Book del '+when(r.quoteAt)+(recent?' · quotazione entro 2 minuti.':' · quotazione da aggiornare.'),'meta'));
  }
  if(r.sourceScreen)detail.append(node('p','Acquisto selezionato da '+r.sourceScreen+'.'));
  if(Number.isFinite(r.sellQty)&&Number.isFinite(r.sellBidEUR))detail.append(node('p','Vendita simulata di '+units(r.sellQty)+' unità al denaro di '+unitEuro(r.sellBidEUR)+'.'));
  if(Number.isFinite(r.buyQty)&&Number.isFinite(r.buyAskEUR))detail.append(node('p','Acquisto simulato di '+units(r.buyQty)+' unità alla lettera di '+unitEuro(r.buyAskEUR)+'.'));
  if(Number.isFinite(r.feesNowEUR))detail.append(node('p','Commissioni di vendita e acquisto'+dateNote+' '+euro(r.feesNowEUR)+'.'));
  if(Number.isFinite(r.reserveEUR)&&r.reserveEUR>0)detail.append(node('p','Importo accantonato '+euro(r.reserveEUR)+'.'));
  if(Number.isFinite(r.saleTaxEUR)&&r.taxBasisKnown)detail.append(node('p','Imposta stimata sulla vendita'+dateNote+' '+euro(r.saleTaxEUR)+'.'));
  if(Number.isFinite(r.taxMaxEUR)&&r.taxBasisKnown===false)detail.append(node('p','Imposta sulla vendita'+dateNote+' fino a '+euro(r.taxMaxEUR)+' nelle ipotesi considerate.'));
  if(Number.isFinite(r.deltaMinEUR)&&Number.isFinite(r.deltaMaxEUR))detail.append(node('p','Differenza netta del cambio al variare del costo fiscale da '+euro(r.deltaMinEUR)+' a '+euro(r.deltaMaxEUR)+'.'));
  if(Number.isFinite(r.holdP10EUR)&&Number.isFinite(r.switchP10EUR))detail.append(node('p','10° percentile del guadagno mantenendo '+euro(r.holdP10EUR)+', con il cambio '+euro(r.switchP10EUR)+'.'));
  if(Number.isFinite(r.prudentDeltaEUR))detail.append(node('p','Differenza prudenziale '+euro(r.prudentDeltaEUR)+' confrontando il 10° percentile del cambio con il 90° del mantenimento.'));
  if(Number.isFinite(r.positionWeightAfterPct))detail.append(node('p','Peso stimato della posizione acquistata dopo il cambio '+percent(r.positionWeightAfterPct)+'.'));
  if(Number.isFinite(r.portfolioAt))detail.append(node('p','Portafoglio osservato il '+when(r.portfolioAt)+'.','meta'));
}
function usesCommonLot(group){
  return group?.objective==='max_switch_net_same_sale' && group.saleBasis?.sellQty>0 && group.saleBasis.baseEUR>0;
}
function rankedSwitches(group,fromId,days){
  const best=new Map(),common=usesCommonLot(group),basis=group?.saleBasis;
  const compare=(a,b)=>b.switchNetEUR-a.switchNetEUR||b.incrementalEUR-a.incrementalEUR||
    (Number.isFinite(b.prudentDeltaEUR)?b.prudentDeltaEUR:-Infinity)-(Number.isFinite(a.prudentDeltaEUR)?a.prudentDeltaEUR:-Infinity)||
    a.toId.localeCompare(b.toId);
  for(const row of Array.isArray(group?.scenarios)?group.scenarios:[]){
    if(row?.fromId!==fromId||row.horizonDays!==days||!row.toId||row.toId===fromId||
       !Number.isFinite(row.incrementalEUR)||!(row.amountEUR>0)||!(row.buyValueEUR>0))continue;
    if(common && (!Number.isFinite(row.switchNetEUR)||!Number.isFinite(row.sellQty)||
       Math.abs(row.sellQty-basis.sellQty)>1e-8||Math.abs(row.amountEUR-basis.baseEUR)>0.011))continue;
    const prior=best.get(row.toId);
    if(!prior||(common && compare(row,prior)<0))best.set(row.toId,row);
  }
  const result=[...best.values()];
  return (common?result.sort(compare):result).slice(0,3);
}
function showSaleBasis(parent,group,rows,opened,key){
  const common=usesCommonLot(group),basis=group?.saleBasis,coverage=group?.coverage;
  if(common){
    const ranged=basis.taxBasisKnown!==true && Number.isFinite(basis.saleProceedsMinEUR) && Number.isFinite(basis.saleProceedsMaxEUR);
    const proceeds=ranged?'da '+euro(basis.saleProceedsMinEUR)+' a '+euro(basis.saleProceedsMaxEUR):euro(basis.saleProceedsEUR);
    parent.append(node('p','Confronto sulla vendita di '+units(basis.sellQty)+' quote · valore lordo '+euro(basis.baseEUR)+' · ricavo netto '+proceeds+'.','lot-basis'));
    if(basis.quantityKnown===false)parent.append(node('p','Quantità del lotto simulata. Verifica le quote effettivamente disponibili.','meta'));
  }else if(rows.length){
    parent.append(node('p','Questa analisi precedente riporta il lotto di ogni proposta. La stessa quantità di vendita per tutte le alternative non è attestata.','lot-basis meta'));
  }
  if(!common && !coverage)return;
  if(Number.isSafeInteger(coverage?.evaluatedCandidates)){
    const funded=Number.isSafeInteger(coverage.fundedCandidates)?' · '+coverage.fundedCandidates+' con acquisto finanziabile':'';
    parent.append(node('p','Candidati valutati '+coverage.evaluatedCandidates+' per questa posizione e scadenza'+funded+'.','sample-coverage meta'));
  }
  const detail=node('details',undefined,'lot-constraints');detail.dataset.key=key;detail.open=opened.has(key);
  detail.append(node('summary','Criteri e limiti del confronto'));
  if(common)detail.append(node('p','Ordine per guadagno netto atteso con il cambio, a parità di vendita, tra i candidati valutati.'));
  if(typeof coverage?.scope==='string' && coverage.scope.trim())detail.append(node('p',coverage.scope));
  if(Number.isFinite(basis?.turnoverLimitPct))detail.append(node('p','La vendita simulata è limitata al '+percent(basis.turnoverLimitPct)+' del valore netto del portafoglio.'));
  if(Number.isFinite(basis?.positionLimitPct))detail.append(node('p','Il peso massimo della posizione acquistata dopo il cambio è il '+percent(basis.positionLimitPct)+'.'));
  if(Number.isFinite(basis?.cashReservePct))detail.append(node('p','La riserva di liquidità prevista dal profilo è il '+percent(basis.cashReservePct)+'.'));
  if(basis?.taxBasisKnown===false)detail.append(node('p','Costo fiscale di acquisto sconosciuto. Il ricavo netto può variare con l’imposta sulla plusvalenza.'));
  parent.append(detail);
}
function usableBook(row,now){
  if(viewingArchive)return false;
  return Number.isSafeInteger(row.quoteAt) && row.quoteAt<=now && now-row.quoteAt<120000;
}
const romeDate=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Rome'});
function formerSwitches(last,fromId,days,now){
  if(last?.status!=='last_observed'||!Number.isSafeInteger(last.sampledAt)||last.sampledAt<=0||last.sampledAt>now||last.scenarios?.length!==3)return [];
  const extended=Object.hasOwn(last,'archiveUntil'),expiry=extended?last.archiveUntil:last.validUntil;
  if(!Number.isSafeInteger(expiry)||expiry<=now)return [];
  if(extended){
    if(expiry<=last.sampledAt||expiry>last.sampledAt+7*86400000||now-last.sampledAt>=7*86400000)return [];
  }else if(now-last.sampledAt>=86400000||romeDate.format(last.sampledAt)!==romeDate.format(now))return [];
  const rows=rankedSwitches(last,fromId,days);
  if(rows.length!==3 || rows.some(r=>r.decision!=='keep'||r.executable!==false||!Number.isSafeInteger(r.quoteAt)||r.quoteAt>last.sampledAt||last.sampledAt-r.quoteAt>120000))return [];
  nextScenarioExpiry=Math.min(nextScenarioExpiry,expiry,(Math.floor(now/60000)+1)*60000);
  return rows;
}
function comparisonAvailability(plan,positions,now){
  const byPosition=Array.isArray(plan?.byPosition)?plan.byPosition:[];
  let live=0,archived=0;
  for(const position of positions || []){
    const holding=byPosition.find(entry=>entry?.fromId===position.id);
    for(const days of fundedPeriods.keys()){
      const group=Array.isArray(holding?.horizons)?holding.horizons.find(entry=>entry?.horizonDays===days):null;
      for(const row of rankedSwitches(group,position.id,days)){
        if(usableBook(row,now))live++;else archived++;
      }
      if(Array.isArray(group?.scenarios) && group.scenarios.length===0)archived+=formerSwitches(group.lastComparison,position.id,days,now).length;
    }
  }
  return {live,archived,available:live+archived>0};
}
function archivedForecastText(sampledAt,rows){
  const times=rows.map(row=>row.quoteAt).filter(Number.isSafeInteger);
  const first=times.length?when(Math.min(...times)):null,last=times.length?when(Math.max(...times)):null;
  const prices=first?' con prezzi del '+first+(last!==first?' – '+last:''):'';
  return 'Previsioni calcolate il '+when(sampledAt)+prices+'. Per una nuova valutazione occorrono quotazioni aggiornate.';
}
function switchCards(parent,rows,opened,historical,ranking){
  for(const r of rows){
    const key=[historical?'past':'run',r.fromId,r.horizonDays,r.toId].join('-');
    const card=node('details',undefined,'proposal'),summary=node('summary');
    const base=r.amountEUR>0?r.amountEUR:null;
    const amount=signedEuro(r.incrementalEUR)+(base?' ('+signedPct(100*r.incrementalEUR/base)+')':'');
    summary.append(node('strong',(ranking?(ranking.indexOf(r)+1)+'. ':'')+(r.toName||r.toId)),node('div',r.toId,'meta'));
    if(Number.isFinite(r.switchNetEUR))summary.append(node('div','Guadagno netto atteso con il cambio '+signedEuro(r.switchNetEUR)+(base?' ('+signedPct(100*r.switchNetEUR/base)+')':''),'meta'));
    summary.append(node('div','Differenza rispetto a mantenere '+amount,'meta'));
    card.dataset.key=key;card.open=opened.has(key);
    const body=node('div');
    let populated=false;
    function populate(){
      if(card.open&&!populated){
        populated=true;
        const now=Date.now(),old=historical||!usableBook(r,now);
        const decision=old?'Previsione archiviata. Per una nuova valutazione occorrono prezzi aggiornati.':
          r.decision==='conditional_review' && r.saleVenueConfirmed!==false?'Cambio da valutare nelle condizioni simulate.':'Il modello non ha confermato un vantaggio del cambio.';
        body.append(node('p',decision,'meta'));
        addSwitchDetail(body,r,key,opened,now,old);
      }
    }
    card.append(summary,body);card.addEventListener('toggle',populate);populate();parent.append(card);
  }
}
function renderPositionAlternatives(root,plan,days,opened){
  const positions=snapshot?.positions||[],now=Date.now();
  for(const p of positions){
    const section=node('section',undefined,'holding-switches');
    section.dataset.fromId=p.id;
    section.append(node('h3',p.name||p.id),node('p',p.id,'meta'));
    const holding=Array.isArray(plan?.byPosition)?plan.byPosition.find(entry=>entry?.fromId===p.id):null;
    const group=holding?.horizons?.find(entry=>entry?.horizonDays===days);
    if(!group){
      section.append(node('p',days===1095?missingThreeYears:'Confronto per questa posizione e questo orizzonte non ancora ricevuto.','meta'));
      root.append(section);continue;
    }
    const rows=rankedSwitches(group,p.id,days);
    const previous=group.lastComparison,prior=Array.isArray(group.scenarios)&&group.scenarios.length===0?formerSwitches(previous,p.id,days,now):[];
    showSaleBasis(section,group,rows,opened,'basis-'+p.id+'-'+days);
    const live=rows.filter(r=>usableBook(r,now)),expired=rows.filter(r=>!usableBook(r,now));
    section.append(node('p',prior.length?prior.length+' alternative nell’ultima previsione del '+when(previous.sampledAt)+' · quotazioni da aggiornare · 0 con quotazioni entro 2 minuti.':
      rows.length+' alternative confrontabili su 3 richieste nella rilevazione · '+live.length+' con quotazioni entro 2 minuti.','meta'));
    if(live.length){
      for(const r of live)nextScenarioExpiry=Math.min(nextScenarioExpiry,r.quoteAt+120000);
      const worthReview=group.decision!=='keep' && live.some(r=>r.decision==='conditional_review' && r.saleVenueConfirmed!==false && r.incrementalEUR>0);
      section.append(node('p',worthReview?'Valuta le alternative che superano i controlli su netto e rischio.':'Mantieni. Il modello non ha confermato un vantaggio del cambio.'));
      switchCards(section,live,opened,false,usesCommonLot(group)?rows:null);
    }else if(!rows.length && !prior.length){
      section.append(node('p',group.reason||(days===1095?missingThreeYears:'Nessuna vendita simulata ha un acquisto finanziabile e due stime confrontabili.')));
    }
    if(expired.length){
      const archive=node('section',undefined,'historical-switches');
      archive.append(node('h4','Ultime previsioni disponibili'),node('p',archivedForecastText(plan?.scenarioCoverage?.asOf ?? snapshot.generatedAt,expired),'meta'));
      switchCards(archive,expired,opened,true,usesCommonLot(group)?rows:null);section.append(archive);
    }else if(Array.isArray(group.scenarios)&&group.scenarios.length===0){
      if(prior.length){
        const archive=node('section',undefined,'historical-switches');
        archive.append(node('h4','Ultime previsioni disponibili'),node('p',archivedForecastText(previous.sampledAt,prior),'meta'));
        showSaleBasis(archive,previous,prior,opened,'past-basis-'+p.id+'-'+days);
        switchCards(archive,prior,opened,true,usesCommonLot(previous)?prior:null);section.append(archive);
      }
    }
    root.append(section);
  }
}

function renderFundedScenarios(){
  const root=$('funded-scenarios'),plan=snapshot?.reallocation,coverage=plan?.scenarioCoverage;
  const opened=new Set(Array.from(root.querySelectorAll('details[open]'),el=>el.dataset.key));
  root.replaceChildren();nextScenarioExpiry=Infinity;
  const days=Number($('funded-horizon').value),hasMatrix=Array.isArray(plan?.byPosition);
  $('funded-horizon-label').hidden=!snapshot?.positions?.length;
  if(!coverage){
    if(snapshot?.positions?.length){renderPositionAlternatives(root,plan,days,opened);return;}
    empty(root,'In attesa del confronto del PC tra mantenere una posizione e finanziare un altro acquisto con la sua vendita.');
    return;
  }
  const available=comparisonAvailability(plan,snapshot?.positions,Date.now()),archivedOnly=available.archived>0 && available.live===0;
  const counts=[];
  if(Number.isSafeInteger(coverage.totalPositions))counts.push(coverage.totalPositions+' posizioni in portafoglio');
  if(Number.isSafeInteger(coverage.examined))counts.push(coverage.examined+' candidati riprezzati');
  if(Number.isSafeInteger(coverage.qualifiedPairs))counts.push(coverage.qualifiedPairs+(archivedOnly?' confronti correnti':' confronti idonei')+', contando gli orizzonti separatamente');
  root.append(node('p',(archivedOnly?'Controllo del ':'Calcolo del ')+when(coverage.asOf)+(counts.length?' · '+counts.join(' · '):'')+'.','meta'));
  if(archivedOnly)root.append(node('p','Le ultime previsioni disponibili conservano le date di calcolo e i prezzi originali. Le quotazioni sono da aggiornare.','meta'));
  if(!hasMatrix)root.append(node('p','Confronto sui lotti di vendita e acquisto simulati, rispetto al mantenimento.','meta'));
  if(plan.scenarios?.length && typeof coverage.reason==='string')root.append(node('p',coverage.reason,'meta'));
  const now=Date.now();
  if(hasMatrix){
    root.append(node('p','Ogni alternativa simula una singola vendita e il reinvestimento del suo ricavo. Confrontala con il mantenimento delle quote indicate.','meta'));
    renderPositionAlternatives(root,plan,days,opened);
    return;
  }
  renderPositionAlternatives(root,plan,days,opened);
  root.append(node('h3','Miglior confronto complessivo ricevuto'));
  const rows=Array.isArray(plan.scenarios)?plan.scenarios:[];
  const label=fundedPeriods.get(days);
  const r=rows.find(item=>item?.horizonDays===days && item.fromId && item.toId && item.fromId!==item.toId);
  const card=node('article',undefined,'proposal');
  card.append(node('div',label,'eyebrow'));
  if(!r){
    card.append(node('h3','Confronto indisponibile'),node('p',days===1095?missingThreeYears:!rows.length && typeof coverage.reason==='string' && coverage.reason.trim()?coverage.reason:'Nessuna coppia ha due quotazioni recenti, stime confrontabili e lotti finanziabili per questo orizzonte.','meta'));
    root.append(card);return;
  }
  const current=r.fromName||r.fromId,target=r.toName||r.toId;
  const title=!usableBook(r,now)?'Confronto storico con '+target:r.decision==='keep'?'Mantieni '+current:'Confronta il passaggio a '+target;
  card.append(node('h3',title));
  if(Number.isFinite(r.switchNetEUR))card.append(node('p','Guadagno netto atteso con il cambio '+signedEuro(r.switchNetEUR)));
  if(Number.isFinite(r.incrementalEUR))card.append(node('p','Differenza rispetto a mantenere '+signedEuro(r.incrementalEUR)));
  addSwitchDetail(card,r,'global-'+days,opened,now,!usableBook(r,now));root.append(card);
}

function renderPlan(){
  renderFundedScenarios();
  const root=$('proposals');root.replaceChildren();const state=displayState(),plan=snapshot?.reallocation;
  $('plan-status').textContent=!snapshot?'Attendi uno snapshot del portafoglio.':!plan?'Il PC non ha ancora inviato un confronto di riallocazione.':!state.canUseProposals?'Confronto da aggiornare: dati non recenti o portafoglio incompleto.':'Scenari del modello, da verificare prima di decidere. Non sono previsioni validate.';
  if(Number.isFinite(snapshot?.cashEUR) && snapshot.cashEUR<0){
    $('plan-status').textContent='Saldo negativo. Nessuna liquidità disponibile per nuovi acquisti.';
    $('constraints').textContent='';return;
  }
  const c=plan?.status==='blocked'?null:plan?.constraints;
  $('constraints').textContent=c?'Limiti usati nel calcolo: '+[c.maxPositionWeightPct!=null?'singola posizione '+percent(c.maxPositionWeightPct):null,c.maxCryptoWeightPct!=null?'crypto '+percent(c.maxCryptoWeightPct):null,c.maxTurnoverPct!=null?'capitale spostato '+percent(c.maxTurnoverPct):null,c.minCashWeightPct!=null?'liquidità '+percent(c.minCashWeightPct):null].filter(Boolean).join(' · ')+' · modificabili nel motore sul PC.':'';
  if(!plan){empty(root,'Nessuna proposta calcolata sui tuoi importi.');return;}
  if(plan.blockedReasons?.length){for(const reason of plan.blockedReasons)root.append(node('p',reason,'notice'));}
  const proposals=plan.proposals || [];
  if(!proposals.length){root.append(node('p',plan.reason || 'Nessuno spostamento supera i controlli di costo, rischio e qualità dei dati. Mantenere il portafoglio resta un risultato possibile.','empty'));return;}
  for(const p of proposals){const card=node('article',undefined,'proposal');card.append(node('div',state.canUseProposals?'SCENARIO DA VALUTARE':'SCENARIO NON AGGIORNATO','eyebrow'),node('h3',(p.fromName || p.fromId || 'Liquidità')+' → '+(p.toName || p.toId || 'Alternativa')),node('p','Capitale considerato: '+euro(p.amountEUR)));const metrics=node('div',undefined,'metrics');metric(metrics,'Vantaggio netto atteso',euro(p.expectedIncrementalNetEUR));metric(metrics,'Imposte vendita oggi',euro(p.saleTaxEUR));metric(metrics,'Costi di esecuzione',euro(p.immediateExecutionCostsEUR));metric(metrics,'Mantenere: netto atteso',euro(p.holdNetExpectedEUR));metric(metrics,'Riallocare: netto atteso',euro(p.reallocateNetExpectedEUR));metric(metrics,'Differenziale prudenziale',euro(p.downsideIncrementalEUR));card.append(metrics);if(p.why)card.append(node('p',p.why,'meta'));if(p.riskNote)card.append(node('p',p.riskNote,'meta'));if(p.concentrationBefore && p.concentrationAfter)card.append(node('p','Posizione maggiore: '+percent(p.concentrationBefore.largestPositionWeight*100)+' → '+percent(p.concentrationAfter.largestPositionWeight*100)+' · quota crypto: '+percent(p.concentrationAfter.cryptoWeight*100)+' · liquidità: '+percent(p.concentrationAfter.cashWeight*100),'meta'));for(const reason of p.blockedReasons || [])card.append(node('p',reason,'notice'));if(p.toId&&p.fromId&&p.toId!==p.fromId)showTargetPerformance(card,p,true);card.append(node('p','Imposte e costi sono già inclusi nel vantaggio netto. Il differenziale prudenziale confronta scenari marginali, non un intervallo di confidenza validato. Nessun ordine automatico.','meta'));root.append(card);}
}
function renderRanks(){
  const type=$('asset-type').value,days=Number($('horizon').value),root=$('rank-list'),meta=$('rank-meta');
  root.replaceChildren();meta.textContent='';nextQuoteExpiry=Infinity;
  if(type!=='both'){renderRankGroup(type,days,root,meta);return;}
  for(const [kind,title] of [['etf','ETF'],['stock','Azioni']]){
    const section=node('section',undefined,'rank-group');
    const label=node('h3','Top 5 '+title),details=node('p',undefined,'meta'),items=node('div');
    section.dataset.assetType=kind;section.append(label,details,items);root.append(section);
    renderRankGroup(kind,days,items,details);
  }
}
function renderRankGroup(type,days,root,meta){
  const coverage=snapshot?.coverage;
  const matching=(snapshot?.rankings||[]).filter(r=>r?.assetType===type && r.horizonDays===days && Number.isFinite(r.netMeanEUR));
  const rows=matching.filter(r=>type==='crypto' || r.capitalEUR===5000)
    .sort((a,b)=>b.netMeanEUR-a.netMeanEUR || a.rank-b.rank).slice(0,5);
  const group=coverage?.rankGroups?.find(g=>g.assetType===type && g.horizonDays===days);
  const screen=coverage?.screeners?.find(s=>s.assetType===type);
  const omitted=coverage?.omittedGroups?.some(g=>g.assetType===type && g.horizonDays===days);
  const covered=screen && fundedPeriods.has(days);
  const description=[];
  if(covered){
    description.push(screen.sourceScreen+' · rilevazione del '+when(coverage.screenerAsOf)+'.');
    if(Number.isInteger(screen.members)){
      description.push(screen.members+' strumenti identificati'+(Number.isInteger(screen.expected)?' su '+screen.expected+' attesi':'')+'.');
    }
    if(Number.isInteger(screen.examined))description.push(screen.examined+' riprezzati nella scheda.');
    else if(Number.isInteger(coverage.screenerExamined))description.push(coverage.screenerExamined+' riprezzati complessivamente tra azioni ed ETF.');
    if(group?.forecastSource==='screener_pg')description.push('Stime del dataset PG.');
    else if(group?.forecastSource==='algsto_tib')description.push('Stime del modello AlgSto su TIB.');
    if(Number.isInteger(group?.population))description.push(group.population+' strumenti con stima nel gruppo.');
    else if(Number.isInteger(group?.eligible))description.push(group.eligible+' con stime per questo orizzonte.');
    if(Number.isInteger(group?.liveCount))description.push(group.liveCount+' con book recente.');
    if(Number.isInteger(group?.referenceCount))description.push(group.referenceCount+' con stima di riferimento.');
  } else if(snapshot)description.push('Snapshot del '+when(snapshot.generatedAt)+'.');
  if(rows.length && days===1095)description.push('Stima esplorativa a 3 anni.');
  meta.textContent=description.join(' ');
  if(!rows.length){
    const message=matching.length?'Nessuna stima confrontabile sul capitale di 5.000 €.':
      omitted?'Il limite di invio ha escluso questo gruppo dal messaggio ricevuto.':
      covered && group?.eligible===0?'Nel campione riprezzato nessuno strumento supera i controlli di netto, rischio e prezzo per questo orizzonte.':
      days===1095?missingThreeYears:'Questa classifica non è disponibile nello snapshot ricevuto.';
    empty(root,message);return;
  }
  const now=Date.now();
  for(const [i,r] of rows.entries()){
    const row=node('article',undefined,'item'),head=node('div',undefined,'item-head'),left=node('div');
    left.append(node('h3',(i+1)+'. '+(r.name||r.id)),node('div',r.id,'meta'));
    head.append(left,node('strong',euro(r.netMeanEUR),'amount'));row.append(head);
    row.append(node('p','Guadagno netto medio stimato su '+euro(r.capitalEUR)+
      (covered && r.forecastSource!=='screener_pg'?' di nuovo capitale, dividendi esclusi.':'.'),'meta'));
    const risk=[];
    if(Number.isFinite(r.priceGrowthPct))risk.push('Crescita stimata del prezzo '+percent(r.priceGrowthPct));
    if(Number.isFinite(r.probabilityGain))risk.push('Probabilità di guadagno del modello '+percent(r.probabilityGain*100));
    if(Number.isFinite(r.netP10EUR))risk.push('10° percentile '+euro(r.netP10EUR));
    if(Number.isFinite(r.netP90EUR))risk.push('90° percentile '+euro(r.netP90EUR));
    if(risk.length)row.append(node('p',risk.join(' · '),'meta'));
    if(r.forecastSource==='screener_pg')row.append(node('p','Stima del modello PG del dataset.','meta'));
    if((r.quoteStatus==='last_estimate' || r.forecastSource==='screener_pg') && Number.isFinite(r.sampledAt))row.append(node('p','Ultima stima disponibile del '+when(r.sampledAt)+'.','meta'));
    if(r.eligibleForPurchase===false)row.append(node('p','Fuori dai criteri di acquisto del modello.','meta'));
    if(r.forecastSource!=='screener_pg' && Number.isFinite(r.askEUR) && Number.isFinite(r.quoteAt)){
    const expiry=r.quoteAt+120000,recent=!viewingArchive && r.quoteStatus!=='last_estimate' && r.quoteAt<=now && now<expiry;
      if(recent)nextQuoteExpiry=Math.min(nextQuoteExpiry,expiry);
      row.append(node('p','Prezzo in acquisto '+unitEuro(r.askEUR)+' del '+when(r.quoteAt)+
        (recent?' · quotazione entro 2 minuti.':' · quotazione da aggiornare.'),'meta'));
    }
    root.append(row);
  }
}
const isReview=item=>/^tr-review-\d{13}$/.test(item?.tag||'');
function alertContent(item){
  const card=node('details',undefined,'alert'),body=node('p',[item.body,alternativeText(item)].filter(Boolean).join('\n\n'));
  body.style.whiteSpace='pre-wrap';if(isReview(item))reviewSourceLinks(body);
  card.append(node('summary',item.title+' · '+when(item.at)),body);
  if(item.alternative?.toIsin && item.alternative.kind==='switch')showTargetPerformance(card,item.alternative,true);
  return card;
}
function boundedRead(promise,fallback){
  let timer;
  return Promise.race([promise.catch(()=>fallback),new Promise(resolve=>{timer=setTimeout(()=>resolve(fallback),1800);})]).finally(()=>clearTimeout(timer));
}
async function archivedReviews(){
  if(!('caches' in window))return [];
  const cache=await caches.open('tr-segnali'),response=await cache.match(new URL('../storico.json',location.href));
  if(!response)return [];
  const list=await response.json();
  return Array.isArray(list)?list.filter(isReview):[];
}
let reviewRead=0;
async function renderAlerts(){
  const sequence=++reviewRead;
  const [list,archive]=await Promise.all([boundedRead(getAlerts(),[]),boundedRead(archivedReviews(),[])]);
  if(sequence!==reviewRead)return;
  const root=$('alert-list'),latest=$('latest-review');
  const expanded=latest.querySelector('details')?.open;
  root.replaceChildren();latest.replaceChildren();
  const merged=new Map();
  const full=reportData?.report;
  const complete=full?[{title:'Rapporto completo importato',body:full.report.text,tag:'tr-review-'+full.report.slotAt,at:full.report.asOf}]:[];
  for(const item of [...list,...archive,...complete]){
    if(!item||!Number.isFinite(item.at)||item.at>Date.now()+120000||typeof item.body!=='string')continue;
    const key=isReview(item)?item.tag:String(item.at);
    const old=merged.get(key);if(item===complete[0]||!old||item.body.length>old.body.length)merged.set(key,item);
  }
  const all=[...merged.values()].sort((a,b)=>b.at-a.at);
  const review=all.find(item=>isReview(item)&&item.body.trim()),matrix=comparisonAvailability(snapshot?.reallocation,snapshot?.positions,Date.now()).available;
  if(review){
    const card=alertContent(review);card.open=!matrix||!!expanded;latest.append(card);
  }else{
    const count=snapshot?.positions?.length??0;
    empty(latest,(count?count+' posizioni sincronizzate. ':'')+(matrix?'La matrice di confronto è disponibile qui sotto. Il rapporto testuale di mezz’ora non è ancora arrivato.':
      'L’analisi non è ancora disponibile su questo dispositivo. Puoi rileggere i dati ricevuti o importare il file completo con Top 5 e riallocazioni.'));
  }
  if($('analysis-recovery'))$('analysis-recovery').hidden=matrix||!!full;
  if(!all.length){empty(root,'Nessun avviso ricevuto su questo telefono.');return;}
  for(const item of all)root.append(alertContent(item));
}
async function displayTransferProgress(){
  const target=$('transfer-progress');
  if(!target)return;
  const progress=reportData?.pending||await boundedRead(getTransferProgress(),null);
  target.hidden=!progress;
  target.textContent=progress?('Aggiornamento del '+when(progress.generatedAt)+' · '+progress.received+' di '+progress.total+' parti ricevute. '+
    (progress.expired?'Trasferimento scaduto. In attesa di un nuovo aggiornamento completo.':snapshot?'È visibile l’ultimo portafoglio completo.':'In attesa del primo portafoglio completo.')):'';
}
let refreshId=0;
async function refresh(){
  const seq=++refreshId;
  const read=await Promise.all([boundedRead(getSnapshot(),currentSnapshot),boundedRead(getClassifications(),classifications),boundedRead(getReportData(),reportData)]);
  if(seq!==refreshId)return;
  const prior=currentSnapshot;
  [currentSnapshot,classifications,reportData]=read;
  if(currentSnapshot&&currentSnapshot.id!==prior?.id)preferArchive=false;
  viewingArchive=!!reportData?.archivedSnapshot&&(!currentSnapshot||preferArchive);
  snapshot=viewingArchive?reportData.archivedSnapshot:currentSnapshot;
  const reading=Promise.all([renderAlerts(),displayTransferProgress()]);
  for(const render of [renderPortfolio,renderIndicativePlan,renderPlan,renderRanks]){
    try{render();}catch(error){showError(error);}
  }
  await reading;
}
$('check-analysis')?.addEventListener('click',()=>refresh().catch(showError));
$('refresh').onclick=()=>refresh().then(()=>{$('action-status').textContent='Letti i dati già ricevuti. L’aggiornamento dal PC arriva tramite notifica.';}).catch(showError);
$('funded-horizon').onchange=renderFundedScenarios;
$('see-top-five').onclick=()=>{$('asset-type').value='both';renderRanks();tab('rankings');$('rankings').scrollIntoView({block:'start'});};
$('asset-type').onchange=renderRanks;$('horizon').onchange=renderRanks;
function showError(e){$('action-status').textContent=String(e?.message || e);}
const b64u=bytes=>btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
function showCode(sub){const j=sub.toJSON();$('subscription-code').value=b64u(new TextEncoder().encode(JSON.stringify({endpoint:j.endpoint,keys:j.keys})));$('code-box').hidden=false;}
async function setupPush(){
  if(!('serviceWorker' in navigator)){$('push-state').textContent='Notifiche non supportate';$('enable-push').hidden=true;return;}
  navigator.serviceWorker.addEventListener('message',e=>{if(e.data?.type==='report-pending'){refresh().catch(showError);return;}if(e.data?.type==='snapshot-pending'){displayTransferProgress().catch(showError);return;}if(['snapshot-error','report-error'].includes(e.data?.type)){showError('Ultimo aggiornamento del PC non salvato. Sono visibili gli ultimi dati disponibili.');return;}if(['snapshot','nuovo','apri','segnale','portfolio-review','portfolio-report'].includes(e.data?.type)){if(['portfolio','reallocate','rankings','alerts'].includes(e.data.tab)){
      const url=new URL(location.href);url.hash='';url.searchParams.set('tab',e.data.tab);
      history.replaceState(history.state,'',url);tab(e.data.tab);
    }refresh().catch(showError);}});
  navigator.serviceWorker.addEventListener('controllerchange',()=>refresh().catch(showError));
  registration=await navigator.serviceWorker.register('../sw.js',{type:'module',scope:'../',updateViaCache:'none'});
  await navigator.serviceWorker.ready;
  const sub=await registration.pushManager?.getSubscription();
  $('setup-hint').textContent='Notifiche e identificazione del telefono sono gestite da TR Segnali. La consegna richiede anche il PC connesso.';
  $('push-state').textContent=sub && typeof Notification!=='undefined' && Notification.permission==='granted'?'Consenso notifiche attivo':'Notifiche da attivare in TR Segnali';
  $('enable-push').textContent='Apri impostazioni TR Segnali';$('enable-push').onclick=()=>{location.href='../';};
  $('show-code').hidden=true;
}
$('copy-code').onclick=async()=>{try{await navigator.clipboard.writeText($('subscription-code').value);$('action-status').textContent='Codice copiato: condividilo solo con il tuo PC.';}catch{$('subscription-code').select();document.execCommand('copy');}};
document.addEventListener('report-imported',()=>refresh().catch(showError));
document.addEventListener('portfolio-imported',event=>{
  ++refreshId;snapshot=currentSnapshot=event.detail;viewingArchive=preferArchive=false;renderAlerts().catch(showError);
  tab('portfolio');renderPortfolio();renderIndicativePlan();renderPlan();renderRanks();
});
function showImport() {
  if(location.hash!=='#importa')return;
  tab('portfolio');
  $('importa').open=true;
  $('importa').scrollIntoView();
}
window.addEventListener('hashchange',showImport);
$('settings-import').addEventListener('click',()=>{if(location.hash==='#importa')showImport();});
$('clear-data').onclick=async()=>{if(!confirm('Cancellare da questo telefono il portafoglio e gli avvisi salvati? La sottoscrizione alle notifiche e l’archivio principale TR Segnali restano attivi.'))return;await clearPrivateData();$('import-status').textContent='';$('import-file').value='';$('snapshot-text').value='';await refresh();$('action-status').textContent='Dati locali cancellati.';};
function recheckVisibleFreshness(){if(document.hidden)return;if(Date.now()>=nextQuoteExpiry)renderRanks();if(Date.now()>=nextScenarioExpiry){renderFundedScenarios();renderAlerts().catch(showError);}if(displayState().status===displayedFreshness)return;renderPortfolio();renderIndicativePlan();renderPlan();}
setInterval(recheckVisibleFreshness,1000);
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')refresh().catch(showError);});
tab(new URLSearchParams(location.search).get('tab') || 'portfolio');showImport();setupPush().catch(showError);
window.addEventListener('pageshow',event=>{if(event.persisted){refresh().catch(showError);registration?.update().catch(()=>{});}});
await migrateLegacyAlerts().catch(showError);await refresh();
