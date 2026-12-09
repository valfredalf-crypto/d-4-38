// Deterministic interpretation of the existing observed-price alert, not a forecast or an order.
export const ACTION_VERSION='observed-action-v1';
const FOOT='Indicazione tecnica sui dati dell’avviso; non prevede il prezzo futuro e non esegue operazioni.';
const quoteRE=/^(.+?):\s*([+\-−]?\d+(?:[.,]\d+)?)\s*%\s+dal massimo\s*\(\s*([\d.,\u00a0 ]+)\s*€\s+alle\s*([^()]+)\)\s*·\s*ora\s*([\d.,\u00a0 ]+)\s*€(?:\s*·\s*oggi\s*([+\-−]?\d+(?:[.,]\d+)?)\s*%(.*))?$/i;
function num(raw){const s=String(raw).replace(/−/g,'-').replace(/[\s\u00a0]/g,'');if(!/^[+\-]?\d+(?:[.,]\d+)?$/.test(s))return null;const n=Number(s.replace(',','.'));return Number.isFinite(n)?n:null;}
function clockOK(text){const m=String(text).trim().match(/^(?:(\d{1,2})\/(\d{1,2}),?\s*)?(\d{1,2}):(\d{2})$/);return !!m&&(!m[1]||(Number(m[1])>=1&&Number(m[1])<=31&&Number(m[2])>=1&&Number(m[2])<=12))&&Number(m[3])<=23&&Number(m[4])<=59;}
function cleanBody(body){return String(body||'').split(/\r?\n/).filter((line,index)=>!/^\s*Su\s+10[.\s]?000\s*€\s+investiti\s*:/i.test(line)&&!(index===0&&/^Azione (?:osservata|suggerita): (Tieni ancora|Rivaluta|Verifica dati)$/.test(line))&&!line.startsWith('Criterio dell’avviso: ')&&line!==FOOT).join('\n').trim();}
function cleanTitle(title){return String(title||'').replace(/^(Tieni ancora|Rivaluta|Verifica dati) · /,'').replace(/^(?:🔻\s*)?(?:Inizia a calare|In calo|Calo osservato):\s*/i,'');}
function parseQuote(line){const m=line.match(quoteRE);if(!m)return null;const signedDD=num(m[2]),peak=num(m[3]),price=num(m[5]),day=m[6]===undefined?null:num(m[6]);const dd=signedDD===null?null:Math.abs(signedDD);const calc=peak>0&&price>0?(1-price/peak)*100:null;const suffix=(m[7]||'').trim();const valid=dd!==null&&dd<100&&peak>0&&price>0&&price<=peak&&day!==null&&day>-100&&clockOK(m[4])&&!m[2].startsWith('+')&&Math.abs(calc-dd)<=.100000001&&!(day<=0&&/^\(ancora in rialzo sulla chiusura di ieri\)$/i.test(suffix));return {valid,dd,day,peak,price,unknownSuffix:!!suffix&&!/^\(ancora in rialzo sulla chiusura di ieri\)$/i.test(suffix)};}
function knownOtherLine(line){return !line.trim()||/^ISIN\s+[A-Z]{2}[A-Z0-9]{9}\d\s*$/.test(line)||/^Dati Trade Republic\. Non è un consiglio di vendita o acquisto\.$/.test(line)||/^Rilevazione di prezzo già avvenuta; non è una previsione di calo futuro\.$/.test(line)||/^Nessun altro (?:segnale|trigger)(?: di rischio)?\.?$/i.test(line);}
export function decorateObservedAlert(input={}){
 if(input.actionVersion==='tr-tattico-v1' && /^tr-tattico-(ingresso|uscita)-[A-Z]{2}[A-Z0-9]{9}\d$/.test(input.tag||'')){
   const action=input.tag.startsWith('tr-tattico-ingresso-')?'Ingresso proposto':'Uscita proposta';
   return {title:String(input.title||action).slice(0,120),body:String(input.body||'').slice(0,2300),action,actionVersion:'tr-tattico-v1',lockscreenTitle:'TR Segnali · '+action,lockscreenBody:'Apri TR Segnali per controllare i dettagli.'};
 }
 const tag=String(input.tag||''),sourceTitle=cleanTitle(input.title),sourceBody=cleanBody(input.body);let action=null,reason='';
 const active=/^tr-portafoglio-calo-(?:g\d+|[A-Z]{2}[A-Z0-9]{9}\d)$/.test(tag);
 if(active){
  const lines=sourceBody.split('\n'),matches=lines.map((line,index)=>({quote:parseQuote(line),line,index})).filter(x=>x.quote),quotes=matches.map(x=>x.quote);
  const unknown=lines.filter((line,index)=>!matches.some(x=>x.index===index)&&!knownOtherLine(line));
  if(!quotes.length||quotes.some(q=>!q.valid)){action='Verifica dati';reason='Variazione giornaliera, massimo, prezzo o orario mancanti/incoerenti: nessuna indicazione di tenuta.';}
  else if(quotes.length>1||/^tr-portafoglio-calo-g/.test(tag)){action='Rivaluta';reason='Avviso con più strumenti: esamina ogni posizione separatamente; nessuna indicazione universale di tenuta o vendita.';}
  else if(quotes[0].day<=0||quotes[0].dd>=1){action='Rivaluta';reason='Giornata non positiva o arretramento dal massimo almeno dell’1%: controlla posizione e limiti di rischio, senza vendita automatica.';}
  else if(unknown.length||quotes[0].unknownSuffix){action='Verifica dati';reason='Il messaggio contiene informazioni ulteriori non interpretabili dalla regola: nessuna tenuta automatica.';}
  else{action='Tieni ancora';reason='Oggi positivo e arretramento dal massimo inferiore all’1%, con prezzi coerenti e nessun altro segnale nel messaggio. Vale solo per questo avviso.';}
 }
 if(action)reason+=' Valutazione riferita ai dati e all’ora di questo avviso.';
 const title=action?action+' · '+sourceTitle:sourceTitle;
 const body=action?'Azione suggerita: '+action+'\n'+sourceBody+'\nCriterio dell’avviso: '+reason+'\n'+FOOT:sourceBody;
 const result={title,body,action,actionReason:reason,actionVersion:ACTION_VERSION,lockscreenTitle:action?'TR Segnali · '+action:'TR Segnali',lockscreenBody:'Apri TR Segnali per leggere i dettagli.'};
 const at=input.originalAt??input.at;if(at!==undefined)result.originalAt=at;
 return result;
}
