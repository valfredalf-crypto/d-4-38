// TR Segnali only. Runtime subscriptions/keys stay on the PC and are never copied into this source.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {decorateObservedAlert} from './observed-action.mjs';
import {resolveRivaluta} from './rivaluta-alternative.mjs';
import {formatProposalTerms} from './report-portafoglio.mjs';
import {holdingChoices} from './revisione-portafoglio.mjs';
import {brokerSample,portfolioPosition,validObservedEvidence,OBSERVED_LIMITS} from './observed-leverage-monitor.mjs';
import {cryptoBook,validObservedCrypto,CRYPTO_LIMITS} from './observed-crypto-monitor.mjs';
const SITE='https://valfredalf-crypto.github.io/d-4-38';
export const fingerprint=endpoint=>createHash('sha256').update(endpoint).digest('hex');
export function selectTarget(subscriptions,config){
 if(!Array.isArray(subscriptions))throw Error('Registro TR Segnali non valido');
 const unique=[...new Map(subscriptions.filter(s=>/^https:\/\//.test(s?.endpoint || '') && s.keys?.p256dh && s.keys?.auth).map(s=>[s.endpoint,s])).values()];
 if(config?.channel!=='segnali' || config?.verifiedBy!=='user_device_id' || !/^[a-f0-9]{64}$/.test(config.endpointHash || ''))return {status:'device_selection_required',targets:[],registered:unique.length};
 const targets=unique.filter(s=>fingerprint(s.endpoint)===config.endpointHash);
 if(targets.length!==1)return {status:'selected_device_not_registered',targets:[],registered:unique.length};
 return {status:'selected',targets,registered:unique.length};
}
export function allowedTag(tag){
 if(tag==='tr-ok' || tag==='tr-fermi')return true;
 return /^tr-(?:notifiche-test|accesso|login|stato|watchdog|verifica)(?:-|$)/.test(tag) || /^tr-portafoglio-calo-(?:on|g\d+|[A-Z]{2}[A-Z0-9]{9}[0-9])$/.test(tag);
}
export function observedNotice(title,body,tag){return decorateObservedAlert({title,body,tag});}
const dt = new Intl.DateTimeFormat('it-IT', {timeZone:'Europe/Rome',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'});
const amount = new Intl.NumberFormat('it-IT',{style:'currency',currency:'EUR',maximumFractionDigits:2});
const price = new Intl.NumberFormat('it-IT',{maximumFractionDigits:6});
const pct = new Intl.NumberFormat('it-IT',{style:'percent',maximumFractionDigits:1});

function validIsin(id) {
  if (typeof id !== 'string' || !/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(id)) return false;
  const digits=Array.from(id,c=>c>='A' ? String(c.charCodeAt(0)-55) : c).join('');
  let total=0;
  for(let i=digits.length-1, factor=1;i>=0;i--,factor=3-factor) {
    const n=Number(digits[i])*factor;
    total+=n>9?n-9:n;
  }
  return total%10===0;
}

export function tacticalNotice(e, now=Date.now()) {
  const validTime=(ts,age)=>Number.isFinite(ts) && ts<=now && now-ts<=age;
  const v=e?.validation;
  if(e?.schema!=='tr-tattico-v1' || !['ingresso','uscita'].includes(e.side) || !validIsin(e.isin)) return null;
  if(e.validated!==true || e.productType!=='ETF' || !Number.isFinite(e.leverage) || Math.abs(e.leverage)<=1 || !/^https:\/\/[^\s]+$/.test(e.productSource||'')) return null;
  if(![1,3].includes(e.horizonSessions) || !Number.isFinite(e.capitalEUR) || e.capitalEUR<=0 || !Number.isFinite(e.netEUR)) return null;
  if(!validTime(e.asOf,120000) || !validTime(e.quoteAt,120000) || e.quoteAt>e.asOf || !Number.isFinite(e.bid) || !Number.isFinite(e.ask) || e.bid<=0 || e.ask<e.bid || !/^[A-Z0-9._-]{1,20}$/i.test(e.exchange||'')) return null;
  if(e.side==='ingresso' ? (e.netEUR<=0 || e.held===true) : (e.netEUR>=0 || e.held!==true || !validTime(e.heldAt,15*60000))) return null;
  if(v?.method!=='momentum-1d-5d-book-window-v1' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v.window||'') || !Number.isFinite(v.winLowerAdjusted) || v.winLowerAdjusted<=0.5 || v.winLowerAdjusted>v.winRate || !Number.isFinite(v.baselineNetEUR) || !Number.isInteger(v.sampleSize) || v.sampleSize<20 || !Number.isInteger(v.trainSize) || v.trainSize<24 ||
    !Number.isFinite(v.winLower95) || v.winLower95<=0.5 || !Number.isFinite(v.winRate) || v.winRate<v.winLower95 || v.winRate>1 ||
    !Number.isFinite(e.probability) || e.probability<=0.5 || e.probability>1 ||
    !Number.isFinite(v.meanNetEUR) || typeof v.source!=='string' || !v.source.trim() || !Number.isFinite(v.cutoff) || v.cutoff<1e12 || v.cutoff>e.asOf) return null;
  if(e.side==='ingresso' ? v.meanNetEUR<=0 : v.meanNetEUR>=0) return null;
  const [stamp,session,side,id,...extra]=String(e.eventKey).split('|');
  if(stamp!=='tactical-v1' || !/^\d{4}-?\d{2}-?\d{2}$/.test(session) || side!==e.side || id!==e.isin || extra.length) return null;
  const entry=e.side==='ingresso';
  const action=entry?'Ingresso proposto':'Uscita proposta';
  const name=String(e.name||e.isin).replace(/[\x00-\x1f\x7f]/g,' ').slice(0,70);
  const title=action+' · '+name;
  const horizon=e.horizonSessions+' '+(e.horizonSessions===1?'seduta':'sedute');
  const body=[
    e.isin+' · ETF · leva '+price.format(e.leverage)+'× · '+horizon+'.',
    (entry?'Lettera di riferimento ':'Denaro di riferimento ')+price.format(entry?e.ask:e.bid)+' € · '+e.exchange+' · '+dt.format(e.quoteAt)+' (Roma).',
    entry?'Su '+amount.format(e.capitalEUR)+', guadagno netto medio stimato '+amount.format(e.netEUR)+'.':'Sul valore detenuto di '+amount.format(e.capitalEUR)+', mantenere fino alla scadenza invece di vendere ora ha una differenza netta stimata di '+amount.format(e.netEUR)+'.',
    'Nei '+v.sampleSize+' casi di verifica fuori campione, la frequenza favorevole alla direzione è '+pct.format(v.winRate)+' (limite inferiore al 95%: '+pct.format(v.winLower95)+').',
    'La leva si ricalcola ogni giorno. Le condizioni possono cambiare prima dell’esecuzione.'
  ].join('\n');
  return {tag:'tr-tattico-'+e.side+'-'+e.isin,title,body,action,actionReason:null,actionVersion:'tr-tattico-v1',lockscreenTitle:'TR Segnali · '+action,lockscreenBody:'Apri TR Segnali per controllare i dettagli.'};
}

export function observedLeverageNotice(e,now=Date.now()){
 if(!validObservedEvidence(e,now))return null;
 const name=String(e.name||e.isin).replace(/[\x00-\x1f\x7f]/g,' ').slice(0,70);
 const rise=e.side==='rise',action=e.action==='consider_entry'?'valuta ingresso':e.action==='consider_exit'?'valuta uscita':null;
 const headline=(rise?'Rialzo rapido osservato':e.movementBasis==='peak_retracement'?'Arretramento dal massimo osservato':'Calo rapido osservato')+(action?' · '+action:'');
 const body=[
  e.isin+' · '+name+' · ETF a leva '+price.format(e.leverage)+'× · '+e.exchange+' · EUR.',
  'Tre o più book Trade Republic in '+Math.round((e.quoteAt-e.baselineAt)/60000)+' minuti; ultimo alle '+dt.format(e.quoteAt)+' (Roma).',
  rise?'Dal prezzo lettera iniziale '+price.format(e.baselineAsk)+' € al denaro attuale '+price.format(e.bid)+' €: '+price.format(e.changePct)+'% osservato su 5.000 € con 2 € di costi ipotetici.':
    e.movementBasis==='peak_retracement'?'Denaro dal massimo osservato '+price.format(e.peakBid)+' € a '+price.format(e.bid)+' €: '+price.format(e.changePct)+'%. Il denaro resta sopra quello iniziale o non mostra un calo sufficiente sull’intera finestra.':
    'Denaro iniziale '+price.format(e.baselineBid)+' € e attuale '+price.format(e.bid)+' €: '+price.format(e.changePct)+'% sulla finestra osservata.',
  'Book attuale: denaro '+price.format(e.bid)+' € · lettera '+price.format(e.ask)+' € · spread '+price.format(e.spreadBps)+' bps.',
  e.action==='consider_entry'?'Ingresso da valutare alla lettera attuale '+price.format(e.ask)+' €; la variazione passata non predice la prossima.':
  e.action==='consider_exit'?'Uscita da valutare al denaro attuale '+price.format(e.bid)+' €; posizione verificata nel portafoglio.':
  (e.portfolioReason||'Portafoglio non verificato.')+' Solo movimento di prezzo, nessuna indicazione di ingresso o uscita.',
  'Osservazione, non previsione né ordine.'
 ].join('\n');
 return {tag:'tr-leva-movimento-'+e.side+'-'+e.isin,title:headline+' · '+name,body,
   action:null,actionVersion:'tr-leva-osservata-v1',lockscreenTitle:'TR Segnali · Movimento ETF a leva',
   lockscreenBody:'Apri TR Segnali per controllare i prezzi osservati.'};
}

export function observedCryptoNotice(e,now=Date.now()){
 if(!validObservedCrypto(e,now))return null;
 const name=String(e.name||e.isin).replace(/[\x00-\x1f\x7f]/g,' ').slice(0,70);
 const rise=e.side==='rise';
 const headline=(rise?'Rialzo rapido crypto osservato':e.movementBasis==='peak_retracement'?
   'Arretramento crypto dal massimo osservato':'Calo rapido crypto osservato')+
   (e.action==='consider_entry'?' · valuta ingresso':e.action==='consider_exit'?' · valuta uscita':'');
 const body=[
  e.isin+' · '+name+' · crypto · '+e.exchange+' · EUR.',
  'Tre o più book Trade Republic in '+Math.round((e.quoteAt-e.baselineAt)/60000)+
    ' minuti; ultimo alle '+dt.format(e.quoteAt)+' (Roma).',
  rise?'Lettera iniziale '+price.format(e.baselineAsk)+' € → denaro attuale '+price.format(e.bid)+
    ' €: '+price.format(e.changePct)+'% osservato prima di imposte e commissioni.':
    'Denaro attuale '+price.format(e.bid)+' €: '+price.format(e.changePct)+
    '% dal '+(e.movementBasis==='peak_retracement'?'massimo osservato':'primo prezzo osservato')+'.',
  'Book attuale: denaro '+price.format(e.bid)+' € · lettera '+price.format(e.ask)+
    ' € · spread '+price.format(e.spreadBps)+' bps.',
  e.bidDepthEUR===null?'Profondità del book non disponibile: avviso di prezzo soltanto.':
    'Profondità denaro '+amount.format(e.bidDepthEUR)+' · lettera '+amount.format(e.askDepthEUR)+'.',
  e.action==='consider_entry'?'Ingresso da valutare alla lettera attuale; liquidità del conto e book verificati.':
  e.action==='consider_exit'?'Uscita da valutare al denaro attuale; quota detenuta e book verificati.':
    (e.portfolioReason||'Portafoglio non verificato.')+' Nessuna indicazione di acquisto o vendita.',
  'Movimento osservato, non previsione né ordine. Il prezzo può invertire rapidamente.'
 ].join('\n');
 return {tag:'tr-crypto-movimento-'+e.side+'-'+e.isin,title:headline+' · '+name,body,
   action:null,actionVersion:'tr-crypto-osservata-v1',lockscreenTitle:'TR Segnali · Movimento crypto',
   lockscreenBody:'Apri TR Segnali per controllare i prezzi osservati.'};
}

export async function prepareObservedNotice({title,body,tag,root},lookup=resolveRivaluta){
 const notice=observedNotice(title,body,tag);
 if(notice.action!=='Rivaluta')return notice;
 if(root && /^tr-portafoglio-calo-/.test(tag)){
  let snapshot;
  try{snapshot=JSON.parse(await fs.promises.readFile(path.join(root,'..','mobile','private','portfolio-snapshot.json'),'utf8'));}catch{}
  const positions=snapshot?.reallocation?.byPosition;
  if(Array.isArray(positions)){
   const id=tag.slice('tr-portafoglio-calo-'.length),asOf=Date.now();
   const group=positions.find(p=>p.fromId===id)?.horizons?.find(h=>h.horizonDays===365);
   const screens=new Map((group?.scenarios||[]).filter(row=>['ETF selezione 2','Azioni selezione 2'].includes(row.sourceScreen)).map(row=>[row.toId,[row.sourceScreen]]));
   const choices=holdingChoices(snapshot,id,snapshot.source?.collectedAt,screens,asOf);
   if(choices.length){
    const money=new Intl.NumberFormat('it-IT',{style:'currency',currency:'EUR'}),first=choices[0];
    const details=choices.map(r=>r.toName+' ('+r.toId+'): vendita '+money.format(r.amountEUR)+', acquisto '+money.format(r.buyValueEUR)+', differenza netta stimata '+money.format(r.incrementalEUR)+'.\n'+formatProposalTerms(r,{compact:true}).join('\n'));
    const basis=choices.every(r=>r.taxBasisKnown)?'':' Base fiscale ipotizzata: nessuna plusvalenza tassabile alla vendita di oggi.';
    const when=new Intl.DateTimeFormat('it-IT',{timeZone:'Europe/Rome',hour:'2-digit',minute:'2-digit'}).format(Math.min(...choices.map(r=>r.quoteAt)));
    return {...notice,body:notice.body+'\nConfronto a 1 anno rispetto a mantenere '+id+' · prezzi delle '+when+' (Roma). '+(first.decision==='keep'?'Il confronto favorisce mantenere.':'Valuta la differenza di rendimento e rischio in Rialloca.')+basis+'\n'+details.join('\n')};
   }
   return {...notice,body:notice.body+'\nApri Rialloca per i confronti per posizione e la data delle quotazioni disponibili.'};
  }
 }
 let alternative;
 try{alternative=await lookup({tag,body,root});}
 catch{alternative={schema:1,kind:'none',horizonDays:365,asOf:Date.now(),examined:0,eligible:0,
   reason:'Confronto a un anno indisponibile perché le fonti non sono leggibili.'};}
 return {...decorateObservedAlert({title,body,tag,alternative}),alternative};
}
export function buildSignalPayload({notice,tag,at=Date.now()}){
 const authRequired=tag==='tr-accesso';
 const financial=!tag.startsWith('tr-notifiche-test'),url=SITE+(notice.action==='Rivaluta'?'/segnali/mobile/?tab=reallocate':'/segnali/');
 const detailTitle=String(notice.title||'').slice(0,120),body=String(notice.body||'');
 const payload={kind:'info',src:'tr',cat:'info',tag,title:authRequired?'TR Segnali - Accesso richiesto':financial?(notice.lockscreenTitle || 'TR Segnali · Monitoraggio'):detailTitle,
   body:authRequired?'Serve un nuovo accesso a Trade Republic sul PC. Apri TR Segnali per i dettagli.':financial?(notice.lockscreenBody || 'Apri TR Segnali per leggere i dettagli.'):body,at,url};
 if(financial){
   payload.detail={title:detailTitle,body,action:notice.action||null,actionReason:notice.actionReason||null,actionVersion:notice.actionVersion||null};
   if(notice.action==='Rivaluta'&&notice.alternative)payload.detail.alternative=notice.alternative;
   if(Buffer.byteLength(JSON.stringify(payload))>3000){
     const pointer=notice.action==='Rivaluta'?'\nApri Rialloca per capitale liberato, netto mantenendo, netto cambiando e differenza alle cinque scadenze.\n'+SITE+'/segnali/mobile/?tab=reallocate':'';
     const rows=body.split('\n').filter(line=>/dal massimo\s*\(/i.test(line)||/^ISIN /.test(line));
     const kept=[];
     for(let i=0;i<rows.length;i++){
       const omitted=rows.length-i-1;
       const next=[...kept,rows[i],...(omitted?['Altre rilevazioni omesse per spazio: '+omitted+'.']:[])].join('\n');
       const trial={...payload,detail:{...payload.detail,body:next+pointer}};
       if(Buffer.byteLength(JSON.stringify(trial))>3000)break;
       kept.push(rows[i]);
     }
     payload.detail.body=kept.join('\n')+(kept.length<rows.length?'\nAltre rilevazioni omesse per spazio: '+(rows.length-kept.length)+'.':'');
     if(!payload.detail.body.trim())payload.detail.body=body.split('\n')[0].slice(0,220);
     payload.detail.body+=pointer;
   }
 }
 if(Buffer.byteLength(JSON.stringify(payload))>3000)throw Error('Avviso oltre il limite; nessun invio');
 return payload;
}
export async function sendSignal({title,body='',tag='tr-screener',evidence,observedLeverage,observedCrypto,ttl=900,root=process.env.TR_LIVE || 'C:/Users/utente/Documents/TR-Screener-Autorun/push'}={}){
 let notice;
 if(observedCrypto!==undefined){
   if(evidence!==undefined||observedLeverage!==undefined||!validObservedCrypto(observedCrypto))
     return {status:'suspended_unvalidated_signal',sent:0,failed:0,channel:'segnali'};
   const e=observedCrypto,now=Date.now(),cache=path.join(root,'data','cache','crypto-tactical');
   let live,market,catalog,venues,state;
   try{
     live=JSON.parse(fs.readFileSync(path.join(cache,'live.json'),'utf8'));
     market=JSON.parse(fs.readFileSync(path.join(cache,'market-status.json'),'utf8'));
     catalog=JSON.parse(fs.readFileSync(path.join(cache,'catalog.json'),'utf8'));
     venues=JSON.parse(fs.readFileSync(path.join(cache,'account-venues.json'),'utf8'));
     state=JSON.parse(fs.readFileSync(path.join(cache,'observed-crypto-state.json'),'utf8'));
   }catch{return {status:'stale_quote',sent:0,failed:0,channel:'segnali'};}
   if(market?.blocked||live.generation!==market.generation||live.asOfMs!==market.asOfMs||
      catalog.generation!==market.generation||
      !catalog.rows?.some(p=>p.isin===e.isin&&p.name===e.name&&p.assetType==='crypto'))
     return {status:'stale_quote',sent:0,failed:0,channel:'segnali'};
   const stored=state?.rows?.[e.isin],fields=['at','bid','ask','bidSize','askSize',
     'bidDepthEUR','askDepthEUR','depthBasis','rawSha256'];
   if(!Array.isArray(stored)||stored.length!==e.samples||
      !stored.every((row,index)=>fields.every(field=>row[field]===e.observations?.[index]?.[field])))
     return {status:'suspended_unvalidated_signal',sent:0,failed:0,channel:'segnali'};
   const checked=cryptoBook({isin:e.isin,assetType:'crypto'},live.rows?.[e.isin],venues,now).sample;
   if(!checked||checked.at!==e.quoteAt||checked.bid!==e.bid||checked.ask!==e.ask||
      checked.exchange!==e.exchange||checked.rawSha256!==e.rawSha256||
      checked.bidSize!==e.bidSize||checked.askSize!==e.askSize||
      checked.bidDepthEUR!==e.bidDepthEUR||checked.askDepthEUR!==e.askDepthEUR||
      checked.depthBasis!==e.depthBasis||
      checked.sessionClose!==e.sessionClose)
     return {status:'stale_quote',sent:0,failed:0,channel:'segnali'};
   if(e.action!=='price_only'){
     let snapshot=null;try{snapshot=JSON.parse(fs.readFileSync(path.join(root,'..','mobile','private','portfolio-source.json'),'utf8'));}catch{}
     const position=portfolioPosition(snapshot,e.isin,now);
     if(position.portfolioAt!==e.portfolioAt||
       e.action==='consider_entry'&&(position.status!=='absent'||position.entryFunded!==true||position.cashObservedAt!==e.cashObservedAt)||
       e.action==='consider_exit'&&(position.status!=='held'||position.quantity!==e.quantity||
         position.quantityObservedAt!==e.quantityObservedAt||checked.bidSize<position.quantity))
       return {status:'portfolio_stale',sent:0,failed:0,channel:'segnali'};
   }
   notice=observedCryptoNotice(e,now);
   if(!notice)return {status:'suspended_unvalidated_signal',sent:0,failed:0,channel:'segnali'};
   tag=notice.tag;ttl=Math.floor((e.quoteAt+CRYPTO_LIMITS.quoteAgeMs-now)/1000);
   if(ttl<1)return {status:'stale_quote',sent:0,failed:0,channel:'segnali'};
 } else if(observedLeverage!==undefined){
   if(evidence!==undefined||!validObservedEvidence(observedLeverage))return {status:'suspended_unvalidated_signal',sent:0,failed:0,channel:'segnali'};
   const e=observedLeverage,now=Date.now();
   const list=JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)),'tactical-products.json'),'utf8'));
   const product=list.find(p=>p.isin===e.isin);
   if(!product||product.name!==e.name||product.sourceUrl!==e.productSource||
      product.leverage*(product.direction==='short'?-1:1)!==e.leverage)return {status:'suspended_unvalidated_signal',sent:0,failed:0,channel:'segnali'};
   const cache=path.join(root,'data','cache','tactical');
   const live=JSON.parse(fs.readFileSync(path.join(cache,'live.json'),'utf8'));
   const market=JSON.parse(fs.readFileSync(path.join(cache,'market-status.json'),'utf8'));
   const venues=JSON.parse(fs.readFileSync(path.join(cache,'account-venues.json'),'utf8'));
   if(live.generation!==market.generation||live.asOfMs!==market.asOfMs)return {status:'stale_quote',sent:0,failed:0,channel:'segnali'};
   const checked=brokerSample(product,live.rows?.[e.isin],venues,now).sample;
   if(!checked||checked.at!==e.quoteAt||checked.bid!==e.bid||checked.ask!==e.ask||checked.exchange!==e.exchange||
      checked.bidSize!==e.bidSize||checked.askSize!==e.askSize||
      checked.bidDepthEUR!==e.bidDepthEUR||checked.askDepthEUR!==e.askDepthEUR||
      checked.rawSha256!==e.rawSha256||checked.sessionClose!==e.sessionClose||
      e.action==='consider_entry'&&checked.askDepthEUR<OBSERVED_LIMITS.entryEUR/OBSERVED_LIMITS.maxDepthShare||
      e.action==='consider_exit'&&(e.quantity>checked.bidSize||e.quantity*checked.bid>OBSERVED_LIMITS.maxDepthShare*checked.bidDepthEUR))
     return {status:'stale_quote',sent:0,failed:0,channel:'segnali'};
   if(e.action!=='price_only'){
     let snapshot=null;try{snapshot=JSON.parse(fs.readFileSync(path.join(root,'..','mobile','private','portfolio-source.json'),'utf8'));}catch{}
     const position=portfolioPosition(snapshot,e.isin,now);
     if(position.portfolioAt!==e.portfolioAt||
        e.action==='consider_entry'&&(position.status!=='absent'||position.entryFunded!==true||position.cashObservedAt!==e.cashObservedAt)||
        e.action==='consider_exit'&&(position.status!=='held'||position.quantity!==e.quantity||
          position.quantityObservedAt!==e.quantityObservedAt||checked.bidSize<position.quantity))
       return {status:'portfolio_stale',sent:0,failed:0,channel:'segnali'};
   }
   notice=observedLeverageNotice(e,now);
   if(!notice)return {status:'suspended_unvalidated_signal',sent:0,failed:0,channel:'segnali'};
   tag=notice.tag;ttl=Math.floor((e.quoteAt+OBSERVED_LIMITS.quoteAgeMs-now)/1000);
   if(ttl<1)return {status:'stale_quote',sent:0,failed:0,channel:'segnali'};
 } else if(evidence!==undefined) {
   notice=tacticalNotice(evidence);
   if(!notice)return {status:'suspended_unvalidated_signal',sent:0,failed:0,channel:'segnali'};
   tag=notice.tag;
   ttl=Math.min(120,Math.floor((evidence.quoteAt+120000-Date.now())/1000));
   if(ttl<1)return {status:'stale_quote',sent:0,failed:0,channel:'segnali'};
 } else {
   if(!title)throw Error('Titolo mancante');
   if(!allowedTag(tag))return {status:'suspended_unvalidated_signal',sent:0,failed:0,channel:'segnali'};
   notice=await prepareObservedNotice({title,body,tag,root});
 }
 title=notice.title;body=notice.body;
 const read=name=>JSON.parse(fs.readFileSync(path.join(root,'data','cache',name),'utf8'));
 let config=null;try{config=read('push-segnali-target.json');}catch{}
 const selection=selectTarget(read('push-iscritti.json'),config);
 if(!selection.targets.length)return {status:selection.status,sent:0,failed:0,registered:selection.registered,channel:'segnali'};
 const keys=read('push-vapid.json'),{sendPush}=await import(pathToFileURL(path.join(root,'lib','webpush.js')).href);
 const topic=createHash('sha256').update(tag).digest('base64url').slice(0,24);
 const payload=buildSignalPayload({notice,tag});let sent=0,failed=0,lastHttp=null;
 for(const sub of selection.targets){const r=await sendPush(sub,payload,keys,{subject:SITE+'/',ttl:evidence||observedLeverage||observedCrypto ? ttl : Math.min(3600,Math.max(60,Number(ttl)||900)),topic});lastHttp=r.status;if(r.ok===true && lastHttp>=200 && lastHttp<300)sent++;else failed++;}
 return {status:sent?'accepted_by_push_service':'failed',sent,failed,lastHttp,channel:'segnali',deviceReceiptVerified:false};
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const [title,body,tag,ttl]=process.argv.slice(2);
 try{const r=await sendSignal({title,body,tag,ttl});console.log(JSON.stringify(r));process.exitCode=r.status==='accepted_by_push_service'?0:1;}catch(e){console.error(e.message);process.exitCode=1;}
}
