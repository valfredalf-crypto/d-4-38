import {validateSnapshot,snapshotState} from './snapshot.mjs';
import {getSnapshot,saveSnapshot,getAlerts,clearPrivateData,migrateLegacyAlerts} from './storage.mjs';
const $=id=>document.getElementById(id);
const euro=v=>Number.isFinite(v)?new Intl.NumberFormat('it-IT',{style:'currency',currency:'EUR',maximumFractionDigits:2}).format(v):'n.d.';
const percent=v=>Number.isFinite(v)?new Intl.NumberFormat('it-IT',{maximumFractionDigits:1}).format(v)+'%':'n.d.';
const when=t=>Number.isFinite(t)?new Date(t).toLocaleString('it-IT',{day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'}):'ora non disponibile';
const node=(tag,text,className)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=String(text);if(className)e.className=className;return e;};
const empty=(parent,text)=>parent.replaceChildren(node('p',text,'empty'));
let snapshot=null,registration=null;
function tab(name){if(!['portfolio','reallocate','rankings','alerts'].includes(name))name='portfolio';for(const el of document.querySelectorAll('.tab'))el.hidden=el.id!==name;for(const b of document.querySelectorAll('nav button'))b.setAttribute('aria-selected',String(b.dataset.tab===name));}
document.querySelectorAll('nav button').forEach(b=>b.onclick=()=>tab(b.dataset.tab));
function metric(parent,label,value){const d=node('div');d.append(node('span',label),node('strong',value));parent.append(d);}
function renderPortfolio(){
  const state=snapshotState(snapshot);$('sync-status').textContent=state.label;
  $('sync-status').className=state.status==='fresh'?'positive':'';
  if(!snapshot){$('sync-detail').textContent='Il portafoglio viene letto dalla sessione Trade Republic del tuo PC.';$('portfolio-count').textContent='';$('portfolio-value').textContent='—';$('cash-value').textContent='—';$('concentration-note').textContent='';$('portfolio-note').textContent='Nessun dato di esempio: attendi la prima sincronizzazione o importa un export compatibile.';empty($('positions'),'Il telefono non ha ancora ricevuto le tue posizioni.');return;}
  $('sync-detail').textContent='Dati del '+when(snapshot.source.collectedAt)+' · inviati '+when(snapshot.generatedAt)+(snapshot.source.portfolioComplete===true?'':' · copertura non confermata');
  const pos=snapshot.positions,known=pos.filter(p=>Number.isFinite(p.marketValueEUR));
  $('portfolio-count').textContent=pos.length+' posizioni';
  $('portfolio-value').textContent=known.length===pos.length?euro(known.reduce((s,p)=>s+p.marketValueEUR,0)):'n.d.';
  $('cash-value').textContent=euro(snapshot.cashEUR);
  $('positions').replaceChildren();
  for(const p of pos){const row=node('article',undefined,'item'),head=node('div',undefined,'item-head'),left=node('div');left.append(node('h3',p.name || p.id),node('div',p.id+' · '+({stock:'Azione',etf:'ETF',crypto:'Crypto'}[p.assetType || p.type] || 'Strumento'),'meta'));head.append(left,node('strong',euro(p.marketValueEUR),'amount'));row.append(head,node('div','Quantità: '+(Number.isFinite(p.quantity)?p.quantity.toLocaleString('it-IT',{maximumFractionDigits:8}):'n.d.')+' · costo fiscale: '+(p.costBasisKnown===true?euro(p.unitCostBasisEUR)+' / unità':'da verificare'),'meta'));$('positions').append(row);}
  const observedTotal=known.reduce((sum,p)=>sum+p.marketValueEUR,0),largest=observedTotal>0 && known.length===pos.length?known.reduce((a,b)=>a.marketValueEUR>=b.marketValueEUR?a:b):null;
  $('concentration-note').textContent=largest?'Concentrazione delle sole posizioni rilevate: '+(largest.name || largest.id)+' pesa '+percent(largest.marketValueEUR/observedTotal*100)+'. Il denominatore esclude liquidità e strumenti non rilevati. È una misura descrittiva, non un ordine di vendita.':'';
  if(!pos.length)empty($('positions'),snapshot.source.portfolioComplete===true?'Nessuna posizione nello snapshot ricevuto.':'Nessuna posizione disponibile: il portafoglio completo non è stato confermato.');
  $('portfolio-note').textContent=state.status==='stale'?'Questo snapshot ha più di 15 minuti. Le proposte non vanno considerate aggiornate. Il PC deve essere acceso, connesso e con la sessione Trade Republic disponibile.':snapshot.source.portfolioComplete===true?'Posizioni importate dalla sessione del PC. Il saldo e i costi fiscali restano n.d. se la fonte non li fornisce.':'Il PC non ha confermato un portafoglio completo: nessuna proposta quantitativa viene presentata come eseguibile.';
}
function renderPlan(){
  const root=$('proposals');root.replaceChildren();const state=snapshotState(snapshot),plan=snapshot?.reallocation;
  $('plan-status').textContent=!snapshot?'Attendi uno snapshot del portafoglio.':!plan?'Il PC non ha ancora inviato un confronto di riallocazione.':!state.canUseProposals?'Confronto da aggiornare: dati non recenti o portafoglio incompleto.':'Scenari del modello, da verificare prima di decidere. Non sono previsioni validate.';
  const c=plan?.status==='blocked'?null:plan?.constraints;
  $('constraints').textContent=c?'Limiti usati nel calcolo: '+[c.maxPositionWeightPct!=null?'singola posizione '+percent(c.maxPositionWeightPct):null,c.maxCryptoWeightPct!=null?'crypto '+percent(c.maxCryptoWeightPct):null,c.maxTurnoverPct!=null?'capitale spostato '+percent(c.maxTurnoverPct):null,c.minCashWeightPct!=null?'liquidità '+percent(c.minCashWeightPct):null].filter(Boolean).join(' · ')+' · modificabili nel motore sul PC.':'';
  if(!plan){empty(root,'Nessuna proposta calcolata sui tuoi importi.');return;}
  if(plan.blockedReasons?.length){for(const reason of plan.blockedReasons)root.append(node('p',reason,'notice'));}
  const proposals=plan.proposals || [];
  if(!proposals.length){root.append(node('p',plan.reason || 'Nessuno spostamento supera i controlli di costo, rischio e qualità dei dati. Mantenere il portafoglio resta un risultato possibile.','empty'));return;}
  for(const p of proposals){const card=node('article',undefined,'proposal');card.append(node('div',state.canUseProposals?'SCENARIO DA VALUTARE':'SCENARIO NON AGGIORNATO','eyebrow'),node('h3',(p.fromName || p.fromId || 'Liquidità')+' → '+(p.toName || p.toId || 'Alternativa')),node('p','Capitale considerato: '+euro(p.amountEUR)));const metrics=node('div',undefined,'metrics');metric(metrics,'Vantaggio netto atteso',euro(p.expectedIncrementalNetEUR));metric(metrics,'Imposte vendita oggi',euro(p.saleTaxEUR));metric(metrics,'Costi di esecuzione',euro(p.immediateExecutionCostsEUR));metric(metrics,'Mantenere: netto atteso',euro(p.holdNetExpectedEUR));metric(metrics,'Riallocare: netto atteso',euro(p.reallocateNetExpectedEUR));metric(metrics,'Differenziale prudenziale',euro(p.downsideIncrementalEUR));card.append(metrics);if(p.why)card.append(node('p',p.why,'meta'));if(p.riskNote)card.append(node('p',p.riskNote,'meta'));if(p.concentrationBefore && p.concentrationAfter)card.append(node('p','Posizione maggiore: '+percent(p.concentrationBefore.largestPositionWeight*100)+' → '+percent(p.concentrationAfter.largestPositionWeight*100)+' · quota crypto: '+percent(p.concentrationAfter.cryptoWeight*100)+' · liquidità: '+percent(p.concentrationAfter.cashWeight*100),'meta'));for(const reason of p.blockedReasons || [])card.append(node('p',reason,'notice'));card.append(node('p','Imposte e costi sono già inclusi nel vantaggio netto. Il differenziale prudenziale confronta scenari marginali, non un intervallo di confidenza validato. Nessun ordine automatico.','meta'));root.append(card);}
}
function renderRanks(){const type=$('asset-type').value,h=Number($('horizon').value),rows=(snapshot?.rankings || []).filter(r=>r.assetType===type && r.horizonDays===h).sort((a,b)=>a.rank-b.rank).slice(0,5),root=$('rank-list');root.replaceChildren();$('rank-meta').textContent=snapshot?'Calcolo del '+when(snapshot.generatedAt)+'. '+(snapshot.coverage?.rankingsIncluded!=null?snapshot.coverage.rankingsIncluded+' righe trasmesse.':''):'';if(!rows.length){empty(root,'Questa classifica non è presente nello snapshot ricevuto. Nessuna stima viene sostituita con zero.');return;}for(const r of rows){const row=node('article',undefined,'item'),head=node('div',undefined,'item-head'),left=node('div');left.append(node('h3',r.rank+'. '+(r.name || r.id)),node('div',r.id,'meta'));head.append(left,node('strong',euro(r.netMeanEUR),'amount'));row.append(head,node('p','Netto medio su '+euro(r.capitalEUR)+' · probabilità di guadagno del modello: '+percent(Number.isFinite(r.probabilityGain)?r.probabilityGain*100:null),'meta'),node('p','Intervallo del modello 10–90%: '+euro(r.netP10EUR)+' / '+euro(r.netP90EUR),'meta'));root.append(row);}}
async function renderAlerts(){const list=await getAlerts(),root=$('alert-list');root.replaceChildren();if(!list.length){empty(root,'Nessun avviso ricevuto su questo telefono.');return;}for(const item of list){const card=node('details',undefined,'alert'),summary=node('summary',item.title);card.append(summary,node('div',when(item.at),'meta'));const body=node('p',item.body);body.style.whiteSpace='pre-wrap';card.append(body);root.append(card);}}
async function refresh(){snapshot=await getSnapshot();renderPortfolio();renderPlan();renderRanks();await renderAlerts();}
$('refresh').onclick=()=>refresh().then(()=>{$('action-status').textContent='Letti i dati già ricevuti. L’aggiornamento dal PC arriva tramite notifica.';}).catch(showError);
$('asset-type').onchange=renderRanks;$('horizon').onchange=renderRanks;
function showError(e){$('action-status').textContent=String(e?.message || e);}
const b64u=bytes=>btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
function showCode(sub){const j=sub.toJSON();$('subscription-code').value=b64u(new TextEncoder().encode(JSON.stringify({endpoint:j.endpoint,keys:j.keys})));$('code-box').hidden=false;}
async function setupPush(){
  if(!('serviceWorker' in navigator)){$('push-state').textContent='Notifiche non supportate';$('enable-push').hidden=true;return;}
  registration=await navigator.serviceWorker.register('../sw.js',{type:'module',scope:'../',updateViaCache:'none'});
  await navigator.serviceWorker.ready;
  navigator.serviceWorker.addEventListener('message',e=>{if(['snapshot','nuovo','apri','segnale'].includes(e.data?.type)){if(e.data.tab)tab(e.data.tab);refresh().catch(showError);}});
  const sub=await registration.pushManager?.getSubscription();
  $('setup-hint').textContent='Notifiche e identificazione del telefono sono gestite da TR Segnali. La consegna richiede anche il PC connesso.';
  $('push-state').textContent=sub && typeof Notification!=='undefined' && Notification.permission==='granted'?'Consenso notifiche attivo':'Notifiche da attivare in TR Segnali';
  $('enable-push').textContent='Apri impostazioni TR Segnali';$('enable-push').onclick=()=>{location.href='../';};
  $('show-code').hidden=true;
}
$('copy-code').onclick=async()=>{try{await navigator.clipboard.writeText($('subscription-code').value);$('action-status').textContent='Codice copiato: condividilo solo con il tuo PC.';}catch{$('subscription-code').select();document.execCommand('copy');}};
$('import-file').onchange=async e=>{try{const f=e.target.files[0];if(!f)return;if(f.size>500000)throw new Error('File oltre il limite di 500 KB');const s=validateSnapshot(JSON.parse(await f.text()));const changed=await saveSnapshot(s);$('action-status').textContent=changed?'Snapshot importato solo su questo telefono.':'Snapshot precedente a quello già presente: ignorato.';await refresh();}catch(e){showError(e);}finally{$('import-file').value='';}};
$('clear-data').onclick=async()=>{if(!confirm('Cancellare da questo telefono il portafoglio e gli avvisi salvati? La sottoscrizione alle notifiche e l’archivio principale TR Segnali restano attivi.'))return;await clearPrivateData();await refresh();$('action-status').textContent='Dati locali cancellati.';};
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')refresh().catch(showError);});
await migrateLegacyAlerts();await refresh();tab(new URLSearchParams(location.search).get('tab') || 'portfolio');setupPush().catch(showError);
