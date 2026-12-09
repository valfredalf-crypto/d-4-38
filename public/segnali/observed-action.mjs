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
const textField=(v,n)=>typeof v==='string'?v.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,' ').trim().slice(0,n):'';
const money=new Intl.NumberFormat('it-IT',{style:'currency',currency:'EUR'});
const prob=new Intl.NumberFormat('it-IT',{style:'percent',maximumFractionDigits:1});
const quoteTime=new Intl.DateTimeFormat('it-IT',{timeZone:'Europe/Rome',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'});
const timestamp=t=>Number.isSafeInteger(t) && t>=1e12 && t<8.64e15;
const nonnegative=x=>Number.isFinite(x) && x>=0;
function validIsin(id){
 if(typeof id!=='string' || !/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(id))return false;
 const digits=Array.from(id,c=>c>='A'?String(c.charCodeAt(0)-55):c).join('');
 let sum=0;
 for(let i=digits.length-1,factor=1;i>=0;i--,factor=3-factor){const n=Number(digits[i])*factor;sum+=n>9?n-9:n;}
 return sum%10===0;
}

export function sanitizeAlternative(value,tag){
 if(value?.schema!==1 || !['switch','new_money','none'].includes(value.kind))return null;
 const reason=textField(value.reason,240);
 const base={schema:1,kind:value.kind,reason};
 if(timestamp(value.asOf))base.asOf=value.asOf;
 for(const key of ['eligible','examined'])if(Number.isSafeInteger(value[key]) && value[key]>=0)base[key]=value[key];
 if(value.kind==='none')return base;
 const id=typeof tag==='string' && tag.startsWith('tr-portafoglio-calo-')?tag.slice('tr-portafoglio-calo-'.length):null;
 if(!validIsin(value.toIsin) || value.toIsin===id || value.toIsin===value.sourceIsin || value.horizonDays!==365 ||
    !timestamp(value.asOf) || !timestamp(value.quoteAt) || !nonnegative(value.capitalEUR) || value.capitalEUR===0 ||
    !textField(value.name,80) || (value.sourceIsin!=null && (!validIsin(value.sourceIsin) || (id && !id.startsWith('g') && id!==value.sourceIsin))))return null;
 if(value.kind==='switch' && (!Number.isFinite(value.holdNetEUR) || !validIsin(value.sourceIsin) || !(Number.isFinite(value.incrementalEUR) && value.incrementalEUR>0) || !nonnegative(value.saleTaxEUR) || !nonnegative(value.costsEUR)))return null;
 if(!['validated','scenario_only'].includes(value.quality))return null;
 if(value.kind==='new_money' && (!(Number.isFinite(value.netEUR) && value.netEUR>0) || !Number.isFinite(value.p10EUR) || !Number.isFinite(value.probability) || value.probability<0 || value.probability>1))return null;
 const result={...base,name:textField(value.name,80),toIsin:value.toIsin,sourceIsin:value.sourceIsin??null,horizonDays:365,quoteAt:value.quoteAt,capitalEUR:value.capitalEUR,quality:value.quality};
 if(timestamp(value.fitAt))result.fitAt=value.fitAt;
 if(value.exchange==='TIB' && typeof value.venueVerified==='boolean'){
   result.exchange='TIB';result.venueVerified=value.venueVerified;
 }
 if(Number.isInteger(value.sri) && value.sri>=1 && value.sri<=7)result.sri=value.sri;
 if(Number.isInteger(value.recommendedYears) && value.recommendedYears>0 && value.recommendedYears<=100)result.recommendedYears=value.recommendedYears;
 if(['global_multi_asset','global_bond','global_equity'].includes(value.class))result.class=value.class;
 const source=value.sourceScenario;
 if(value.kind==='new_money' && value.capitalEUR===5000 && validIsin(result.sourceIsin) && source?.exchange==='TIB' &&
    typeof source.venueVerified==='boolean' && timestamp(source.quoteAt) && timestamp(source.fitAt) &&
    Number.isFinite(source.netEUR) && Number.isFinite(source.p10EUR) && source.p10EUR>=-value.capitalEUR &&
    source.p10EUR<=source.netEUR && Number.isFinite(source.probability) && source.probability>=0 && source.probability<=1){
   result.sourceScenario={netEUR:source.netEUR,p10EUR:source.p10EUR,probability:source.probability,quoteAt:source.quoteAt,
     fitAt:source.fitAt,exchange:'TIB',venueVerified:source.venueVerified};
 }
 for(const key of ['netEUR','p10EUR','probability','incrementalEUR','saleTaxEUR','costsEUR','holdNetEUR'])if(Number.isFinite(value[key]))result[key]=value[key];
 return result;
}

export function alternativeText(item){
 if(item?.action!=='Rivaluta')return '';
 const v=sanitizeAlternative(item.alternative,item.tag);
 if(!v || v.kind==='none')return 'Alternativa da confrontare: '+(v?.reason || 'Nessun confronto con dati verificati disponibile per questo avviso.');
 const lines=[v.kind==='switch'?'Riallocazione da valutare':'Alternativa per nuovo capitale',v.name+' · ISIN '+v.toIsin];
 if(v.kind==='switch'){
  lines.push('Confronto a un anno su '+money.format(v.capitalEUR)+': vantaggio netto stimato rispetto a mantenere '+v.sourceIsin+' '+money.format(v.incrementalEUR)+'.');
  lines.push('Netto stimato mantenendo la posizione: '+money.format(v.holdNetEUR)+'.');
  lines.push('Imposte stimate sulla vendita '+money.format(v.saleTaxEUR)+' · costi stimati '+money.format(v.costsEUR)+'.');
 }else{
  lines.push('Scenario di modello su '+money.format(v.capitalEUR)+' di nuovo capitale, a un anno: guadagno netto medio stimato '+money.format(v.netEUR)+', 10° percentile '+money.format(v.p10EUR)+', frequenza di guadagno negli scenari '+prob.format(v.probability)+'.');
  const origin=v.sourceScenario;
  if(origin){
   const venue=origin.venueVerified?'TIB verificata per il conto':'TIB pubblica';
   lines.push('Se investissi oggi la stessa cifra nel fondo segnalato ('+v.sourceIsin+'), sullo stesso orizzonte: netto medio stimato '+money.format(origin.netEUR)+', 10° percentile '+money.format(origin.p10EUR)+', frequenza di guadagno negli scenari '+prob.format(origin.probability)+'. Quotazione '+venue+' del '+quoteTime.format(origin.quoteAt)+' (Roma).');
  }
  lines.push('Il confronto riguarda nuovo capitale. L’effetto di vendere la posizione attuale resta da verificare.');
 }
 const classes={global_multi_asset:'multi-asset globale',global_bond:'obbligazionario globale',global_equity:'azionario globale'};
 const kid=[classes[v.class],v.sri?'rischio SRI '+v.sri+'/7':null,v.recommendedYears?'periodo di detenzione raccomandato '+v.recommendedYears+' anni':null].filter(Boolean);
 if(kid.length)lines.push('Dati del KID: '+kid.join(' · ')+'.');
 if(v.reason)lines.push(v.reason);
 if(v.fitAt)lines.push('Ultima stima del '+quoteTime.format(v.fitAt)+' (Roma).');
 const venue=v.exchange==='TIB'?(v.venueVerified?' TIB verificata per il conto':' TIB pubblica'):'';
 lines.push('Quotazione'+venue+' del '+quoteTime.format(v.quoteAt)+' (Roma).');
 return lines.join('\n');
}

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
 if(action==='Rivaluta'){const value=sanitizeAlternative(input.alternative,tag);if(value)result.alternative=value;}
 const at=input.originalAt??input.at;if(at!==undefined)result.originalAt=at;
 return result;
}
