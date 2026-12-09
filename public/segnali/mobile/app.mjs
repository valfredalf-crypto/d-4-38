import {alternativeText} from '../observed-action.mjs';
import {MAX_SNAPSHOT_BYTES,validateSnapshot,snapshotState,reviewSourceLinks} from './snapshot.mjs';
import {getSnapshot,saveSnapshot,getAlerts,clearPrivateData,migrateLegacyAlerts,getClassifications,setClassification} from './storage.mjs';
import {buildBalancedPlan,positionClass} from './balanced-plan.mjs';
const $=id=>document.getElementById(id);
const euro=v=>Number.isFinite(v)?new Intl.NumberFormat('it-IT',{style:'currency',currency:'EUR',maximumFractionDigits:2}).format(v):'n.d.';
const percent=v=>Number.isFinite(v)?new Intl.NumberFormat('it-IT',{maximumFractionDigits:1}).format(v)+'%':'n.d.';
const when=t=>Number.isFinite(t)?new Date(t).toLocaleString('it-IT',{day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'}):'ora non disponibile';
const node=(tag,text,className)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=String(text);if(className)e.className=className;return e;};
const empty=(parent,text)=>parent.replaceChildren(node('p',text,'empty'));
let snapshot=null,registration=null,classifications={},displayedFreshness=null;
function tab(name){if(!['portfolio','reallocate','rankings','alerts'].includes(name))name='portfolio';for(const el of document.querySelectorAll('.tab'))el.hidden=el.id!==name;for(const b of document.querySelectorAll('nav button'))b.setAttribute('aria-selected',String(b.dataset.tab===name));}
document.querySelectorAll('nav button').forEach(b=>b.onclick=()=>tab(b.dataset.tab));
function metric(parent,label,value){const d=node('div');d.append(node('span',label),node('strong',value));parent.append(d);}
function renderPortfolio(){
  const state=snapshotState(snapshot);displayedFreshness=state.status;$('sync-status').textContent=state.label;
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
  $('portfolio-note').textContent=state.status==='stale'?'Questo snapshot ha più di 15 minuti. Le proposte non vanno considerate aggiornate. Il PC deve essere acceso, connesso e con la sessione Trade Republic disponibile.':snapshot.source.portfolioComplete===true?'Posizioni importate dalla sessione del PC. Il saldo e i costi fiscali restano n.d. se la fonte non li fornisce.':'Il PC non ha confermato un portafoglio completo: nessuna proposta quantitativa viene presentata come eseguibile.';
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
  const p=buildBalancedPlan(snapshot,classifications);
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

function renderPlan(){
  const root=$('proposals');root.replaceChildren();const state=snapshotState(snapshot),plan=snapshot?.reallocation;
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
  for(const p of proposals){const card=node('article',undefined,'proposal');card.append(node('div',state.canUseProposals?'SCENARIO DA VALUTARE':'SCENARIO NON AGGIORNATO','eyebrow'),node('h3',(p.fromName || p.fromId || 'Liquidità')+' → '+(p.toName || p.toId || 'Alternativa')),node('p','Capitale considerato: '+euro(p.amountEUR)));const metrics=node('div',undefined,'metrics');metric(metrics,'Vantaggio netto atteso',euro(p.expectedIncrementalNetEUR));metric(metrics,'Imposte vendita oggi',euro(p.saleTaxEUR));metric(metrics,'Costi di esecuzione',euro(p.immediateExecutionCostsEUR));metric(metrics,'Mantenere: netto atteso',euro(p.holdNetExpectedEUR));metric(metrics,'Riallocare: netto atteso',euro(p.reallocateNetExpectedEUR));metric(metrics,'Differenziale prudenziale',euro(p.downsideIncrementalEUR));card.append(metrics);if(p.why)card.append(node('p',p.why,'meta'));if(p.riskNote)card.append(node('p',p.riskNote,'meta'));if(p.concentrationBefore && p.concentrationAfter)card.append(node('p','Posizione maggiore: '+percent(p.concentrationBefore.largestPositionWeight*100)+' → '+percent(p.concentrationAfter.largestPositionWeight*100)+' · quota crypto: '+percent(p.concentrationAfter.cryptoWeight*100)+' · liquidità: '+percent(p.concentrationAfter.cashWeight*100),'meta'));for(const reason of p.blockedReasons || [])card.append(node('p',reason,'notice'));card.append(node('p','Imposte e costi sono già inclusi nel vantaggio netto. Il differenziale prudenziale confronta scenari marginali, non un intervallo di confidenza validato. Nessun ordine automatico.','meta'));root.append(card);}
}
function renderRanks(){const type=$('asset-type').value,h=Number($('horizon').value),rows=(snapshot?.rankings || []).filter(r=>r.assetType===type && r.horizonDays===h).sort((a,b)=>a.rank-b.rank).slice(0,5),root=$('rank-list');root.replaceChildren();$('rank-meta').textContent=snapshot?'Calcolo del '+when(snapshot.generatedAt)+'. '+(snapshot.coverage?.rankingsIncluded!=null?snapshot.coverage.rankingsIncluded+' righe trasmesse.':''):'';if(!rows.length){empty(root,'Questa classifica non è presente nello snapshot ricevuto. Nessuna stima viene sostituita con zero.');return;}for(const r of rows){const row=node('article',undefined,'item'),head=node('div',undefined,'item-head'),left=node('div');left.append(node('h3',r.rank+'. '+(r.name || r.id)),node('div',r.id,'meta'));head.append(left,node('strong',euro(r.netMeanEUR),'amount'));row.append(head,node('p','Netto medio su '+euro(r.capitalEUR)+' · probabilità di guadagno del modello: '+percent(Number.isFinite(r.probabilityGain)?r.probabilityGain*100:null),'meta'),node('p','Intervallo del modello 10–90%: '+euro(r.netP10EUR)+' / '+euro(r.netP90EUR),'meta'));root.append(row);}}
async function renderAlerts(){const list=await getAlerts(),root=$('alert-list');root.replaceChildren();if(!list.length){empty(root,'Nessun avviso ricevuto su questo telefono.');return;}for(const item of list){const card=node('details',undefined,'alert'),summary=node('summary',item.title);card.append(summary,node('div',when(item.at),'meta'));const body=node('p',[item.body,alternativeText(item)].filter(Boolean).join('\n\n'));body.style.whiteSpace='pre-wrap';if(/^tr-review-\d{13}$/.test(item.tag||''))reviewSourceLinks(body);card.append(body);root.append(card);}}
async function refresh(){[snapshot,classifications]=await Promise.all([getSnapshot(),getClassifications()]);renderPortfolio();renderIndicativePlan();renderPlan();renderRanks();await renderAlerts();}
$('refresh').onclick=()=>refresh().then(()=>{$('action-status').textContent='Letti i dati già ricevuti. L’aggiornamento dal PC arriva tramite notifica.';}).catch(showError);
$('asset-type').onchange=renderRanks;$('horizon').onchange=renderRanks;
function showError(e){$('action-status').textContent=String(e?.message || e);}
const b64u=bytes=>btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
function showCode(sub){const j=sub.toJSON();$('subscription-code').value=b64u(new TextEncoder().encode(JSON.stringify({endpoint:j.endpoint,keys:j.keys})));$('code-box').hidden=false;}
async function setupPush(){
  if(!('serviceWorker' in navigator)){$('push-state').textContent='Notifiche non supportate';$('enable-push').hidden=true;return;}
  registration=await navigator.serviceWorker.register('../sw.js',{type:'module',scope:'../',updateViaCache:'none'});
  await navigator.serviceWorker.ready;
  navigator.serviceWorker.addEventListener('message',e=>{if(e.data?.type==='snapshot-error'){showError('Ultimo aggiornamento del PC non salvato. Sono visibili gli ultimi dati disponibili.');return;}if(['snapshot','nuovo','apri','segnale'].includes(e.data?.type)){if(e.data.tab)tab(e.data.tab);refresh().catch(showError);}});
  const sub=await registration.pushManager?.getSubscription();
  $('setup-hint').textContent='Notifiche e identificazione del telefono sono gestite da TR Segnali. La consegna richiede anche il PC connesso.';
  $('push-state').textContent=sub && typeof Notification!=='undefined' && Notification.permission==='granted'?'Consenso notifiche attivo':'Notifiche da attivare in TR Segnali';
  $('enable-push').textContent='Apri impostazioni TR Segnali';$('enable-push').onclick=()=>{location.href='../';};
  $('show-code').hidden=true;
}
$('copy-code').onclick=async()=>{try{await navigator.clipboard.writeText($('subscription-code').value);$('action-status').textContent='Codice copiato: condividilo solo con il tuo PC.';}catch{$('subscription-code').select();document.execCommand('copy');}};
async function importPortfolio(readText,fileName) {
  const status=$('import-status');
  status.textContent='Lettura del portafoglio in corso…';
  try {
    const text=(await readText()).trim();
    if(!text)throw new Error('Il testo è vuoto. Copia l’intero contenuto del file JSON.');
    if(new Blob([text]).size>MAX_SNAPSHOT_BYTES)throw new Error('Il limite per il portafoglio è 500 KB.');
    if(/^(?:<|https?:\/\/)/i.test(text))throw new Error('Hai scelto una pagina o un link. Scarica il file JSON da Drive oppure incolla il suo contenuto.');
    let value;
    try { value=JSON.parse(text); }
    catch { throw new Error('JSON illeggibile. Verifica di aver copiato l’intero file del portafoglio.'); }
    const incoming=validateSnapshot(value);
    const changed=await saveSnapshot(incoming);
    await refresh();
    tab('portfolio');
    const description=snapshot.positions.length+' posizioni, dati del '+when(snapshot.source.collectedAt)+'.';
    if(changed)status.textContent='Portafoglio importato. '+description;
    else if(snapshot.id===incoming.id)status.textContent='Questo portafoglio è già presente. '+description;
    else status.textContent='Sul dispositivo è già presente un aggiornamento di pari data o più recente. '+description;
    if(fileName)status.textContent+=' File scelto: '+fileName+'.';
    $('snapshot-text').value='';
  } catch(error) {
    status.textContent=error?.name==='NotReadableError'||error?.name==='NotFoundError'
      ?'Il file non è accessibile. Salvalo in File su iPhone oppure incolla il testo JSON.'
      :String(error?.message||error);
  }
}
$('import-file').onchange=async e=>{
  const file=e.target.files?.[0];
  if(!file)return;
  await importPortfolio(()=>{
    if(file.size>MAX_SNAPSHOT_BYTES)throw new Error('Il limite per il portafoglio è 500 KB.');
    return file.text();
  },file.name);
};
$('import-text').onclick=()=>importPortfolio(()=>$('snapshot-text').value);
function showImport() {
  if(location.hash!=='#importa')return;
  tab('portfolio');
  $('importa').open=true;
  $('importa').scrollIntoView();
}
window.addEventListener('hashchange',showImport);
$('settings-import').addEventListener('click',()=>{if(location.hash==='#importa')showImport();});
$('clear-data').onclick=async()=>{if(!confirm('Cancellare da questo telefono il portafoglio e gli avvisi salvati? La sottoscrizione alle notifiche e l’archivio principale TR Segnali restano attivi.'))return;await clearPrivateData();$('import-status').textContent='';$('import-file').value='';$('snapshot-text').value='';await refresh();$('action-status').textContent='Dati locali cancellati.';};
function recheckVisibleFreshness(){if(document.hidden || snapshotState(snapshot).status===displayedFreshness)return;renderPortfolio();renderIndicativePlan();renderPlan();}
setInterval(recheckVisibleFreshness,1000);
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')refresh().catch(showError);});
await migrateLegacyAlerts();await refresh();tab(new URLSearchParams(location.search).get('tab') || 'portfolio');showImport();setupPush().catch(showError);
